import { env } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { noteError } from "../observe/current-call";
import { describeError } from "../redact";
import { companyUsage } from "../state";
import type { UsageKind } from "../state/company-usage";
import type { TenantContext } from "../tenant";
import { toolError } from "../tools/errors";
import { PLANS, PLANS_PAGE } from "./plans";

/**
 * THE PLAN CHECK.
 *
 * The plan is in Neon and is read again on every request (ctx.plan). The count
 * is in the company's own Durable Object (src/state/company-usage.ts). Neither
 * is ever kept in the Worker's memory.
 */

/** Our own page where a manager chooses a plan, signed in, in their browser. */
export const plansUrl = (): string => new URL(PLANS_PAGE, env.BETTER_AUTH_URL).href;

/**
 * Tools that never use up a call. A company over its limit must still be able
 * to see its plan, change it, and remove somebody.
 */
export const NOT_COUNTED: ReadonlySet<string> = new Set(["get_my_plan", "upgrade_plan", "remove_member"]);

const WHAT: Record<UsageKind, { one: string; many: string }> = {
  toolCalls: { one: "tool call", many: "tool calls" },
};
const number = new Intl.NumberFormat("en-US");
/** "1 tool call", "2,000 tool calls". */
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
      : `${role === "manager" ? "The user can" : "A manager of the company can"} choose a bigger plan at ${plansUrl()} (give the user this link, it opens in their browser).`;
  return `Plan limit reached: ${what} Nothing was done, and trying again won't help. The limit resets on ${dayName(resetsOn(month))} (UTC). ${then}`;
}

/** Counts what is about to be done. Null when the plan allows it, otherwise the message to return. */
export async function takeUsage(ctx: Caller, kind: UsageKind, amount = 1): Promise<string | null> {
  const { allowed, used, month } = await companyUsage(ctx).take({ kind, amount, limit: PLANS[ctx.plan][kind] });
  return allowed ? null : limitReached(ctx, kind, amount, used, month);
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
        return toolError(`${name} could not start just now, because the company's plan couldn't be checked. Nothing was done. Wait a moment and try once more; if it fails again, tell the user that Stockroom is unavailable.`);
      }
      return refusal ? toolError(refusal) : handler(...args);
    });
  };
  server.registerTool = counting as unknown as typeof server.registerTool;
}
