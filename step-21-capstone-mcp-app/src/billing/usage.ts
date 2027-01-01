import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { forCatalog } from "../db/tenant";
import { noteError } from "../observe/current-call";
import { describeError } from "../redact";
import { companyUsage } from "../state";
import type { UsageKind } from "../state/company-usage";
import type { TenantContext } from "../tenant";
import { toolError } from "../tools/errors";
import { isLower, PLANS, PLANS_PAGE, type PlanName } from "./plans";
import { readPlan } from "./store";

/**
 * THE PLAN CHECK (plan.md, sections 3 and 4).
 *
 * The plan is in Neon and is read again on every request (ctx.plan). The count
 * is in the company's own Durable Object (src/state/company-usage.ts). Neither
 * is ever kept in the Worker's memory.
 */

/** Our own page where an admin chooses a plan, signed in, in their browser. */
export const plansUrl = (): string => new URL(PLANS_PAGE, env.BETTER_AUTH_URL).href;

/** An action that uses this share of a month's limit, or more, is confirmed first. */
export const LARGE_SHARE = 0.1;

/**
 * Tools that never use up a call. A company over its limit must still be able
 * to see its plan, change it, and remove somebody. And the two status tools are
 * called again and again by their widgets.
 */
export const NOT_COUNTED: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan", "get_report_status", "get_import_status", "remove_member"]);

const WHAT: Record<UsageKind, { one: string; many: string }> = {
  toolCalls: { one: "tool call", many: "tool calls" },
  reportYears: { one: "report year", many: "report years" },
  importedRows: { one: "imported row", many: "imported rows" },
};
const number = new Intl.NumberFormat("en-US");
/** "1 report year", "2,000 tool calls". */
export const amountOf = (kind: UsageKind, n: number): string => `${number.format(n)} ${n === 1 ? WHAT[kind].one : WHAT[kind].many}`;

type Caller = Pick<TenantContext, "orgId" | "role" | "plan">;

/** The first day of the month after `month` (YYYY-MM), when everything starts from zero. */
export function resetsOn(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return new Date(Date.UTC(year, m, 1)).toISOString().slice(0, 10);
}
const inWords = (date: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(new Date(`${date}T00:00:00Z`));
export const monthName = (month: string): string => inWords(`${month}-01`, { month: "long" });
export const dayName = (date: string): string => inWords(date, { day: "numeric", month: "long", year: "numeric" });

/**
 * What the model reads at a limit. It always begins with the same words, so that
 * the audit log and the call log can tell it from a fault (src/audit.ts).
 */
function limitReached({ plan, role }: Caller, kind: UsageKind, amount: number, used: number, month: string): string {
  const { name, [kind]: limit } = PLANS[plan];
  const left = Math.max(0, limit - used);
  const what =
    left === 0
      ? `your company has used all ${amountOf(kind, limit)} of its ${name} plan for ${monthName(month)}.`
      : `this needs ${amountOf(kind, amount)}, and your company has ${number.format(left)} of ${number.format(limit)} left on its ${name} plan for ${monthName(month)}.`;
  const then =
    plan === "team"
      ? "This is the largest plan."
      : `${role === "admin" ? "The user can" : "An admin of the company can"} choose a bigger plan at ${plansUrl()} (give the user this link, it opens in their browser).`;
  return `Plan limit reached: ${what} Nothing was done, and trying again won't help. The limit resets on ${dayName(resetsOn(month))} (UTC). ${then}`;
}

/** Counts what is about to be done. Null when the plan allows it, otherwise the message to return. */
export async function takeUsage(ctx: Caller, kind: UsageKind, amount = 1, id?: string): Promise<string | null> {
  const { allowed, used, month } = await companyUsage(ctx).take({ kind, amount, limit: PLANS[ctx.plan][kind], id });
  return allowed ? null : limitReached(ctx, kind, amount, used, month);
}

/**
 * Takes back what was counted for work that didn't run after all. Best effort:
 * if it fails, the company is short by that much until the month ends.
 */
export async function giveBack(ctx: Pick<TenantContext, "orgId">, id: string): Promise<void> {
  await companyUsage(ctx)
    .giveBack(id)
    .catch((err) => console.error("usage not given back", { orgId: ctx.orgId, id, error: describeError(err) }));
}

/** Thrown to undo the record of a report or import that the plan doesn't allow. */
export class PlanLimitError extends Error {}

/**
 * Looks ahead, before asking the user anything: would this fit, and how much of
 * the month would it use? It counts nothing. takeUsage decides, right before
 * the work starts, because a colleague may use the rest in between.
 */
export async function lookAhead(ctx: Caller, kind: UsageKind, amount: number): Promise<{ refusal: string } | { refusal: null; large: boolean; line: string }> {
  const usage = await companyUsage(ctx).read();
  const { name, [kind]: limit } = PLANS[ctx.plan];
  const used = usage[kind];
  if (used + amount > limit) return { refusal: limitReached(ctx, kind, amount, used, usage.month) };
  const share = Math.round((100 * amount) / limit);
  return {
    refusal: null,
    large: amount / limit >= LARGE_SHARE,
    line: `This uses ${amountOf(kind, amount)}, ${share < 1 ? "less than 1" : share}% of your company's ${number.format(limit)} a month on the ${name} plan. ${number.format(limit - used - amount)} will be left until ${dayName(resetsOn(usage.month))}.`,
  };
}

/**
 * For work that runs later: why it must stop, or null. A report or an import
 * remembers the plan it was started on. If the company has a smaller one by now,
 * because it cancelled or stopped paying, the work isn't finished on a plan
 * that nobody pays for.
 */
export async function planDropped(orgId: string, startedOn: PlanName | undefined, what: "report" | "import"): Promise<string | null> {
  // Free is the smallest plan, so there is nothing to read. Only a message from before plans existed names none.
  if (startedOn === undefined || startedOn === "free") return null;
  const { plan } = await forCatalog({ orgId }, (db) => readPlan(db, orgId), { readOnly: true });
  if (!isLower(plan, startedOn)) return null;
  return `The company's plan changed from ${PLANS[startedOn].name} to ${PLANS[plan].name} before this ${what} was finished, so it was stopped.`;
}

type Handler = (...args: unknown[]) => Promise<unknown>;

/**
 * Checks the plan at the start of every tool registered on `server` from now on.
 * One place, called before the first tool is registered (src/server.ts), so a new
 * tool can't be forgotten: it is counted unless NOT_COUNTED names it.
 *
 * By then the token, the membership, the per-minute limit, the scope and the
 * input have been checked, so a call refused for one of those isn't counted. A
 * call that reaches its tool counts, also when the tool then fails.
 *
 * If the count can't be made, the call is refused: a limit that disappears when
 * something breaks is no limit.
 */
export function countToolCalls(server: McpServer, ctx: TenantContext): void {
  const register = server.registerTool.bind(server) as unknown as (name: string, config: object, handler: Handler) => unknown;
  const counting = (name: string, config: object, handler: Handler) => {
    if (NOT_COUNTED.has(name)) return register(name, config, handler);
    return register(name, config, async (...args) => {
      let refusal: string | null;
      try {
        refusal = await takeUsage(ctx, "toolCalls");
      } catch (err) {
        noteError(err);
        console.error("plan usage unavailable", { orgId: ctx.orgId, requestId: ctx.requestId, tool: name, error: describeError(err) });
        return toolError(`${name} could not start just now, because the company's plan couldn't be checked. Nothing was done. Wait a moment and try once more; if it fails again, tell the user the sales service is unavailable.`);
      }
      return refusal ? toolError(refusal) : handler(...args);
    });
  };
  server.registerTool = counting as unknown as typeof server.registerTool;
}
