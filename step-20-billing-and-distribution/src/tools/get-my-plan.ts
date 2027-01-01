import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { PLAN_NAMES, PLANS } from "../billing/plans";
import { readPlan } from "../billing/store";
import { amountOf, dayName, monthName, resetsOn } from "../billing/usage";
import { forCatalog } from "../db/tenant";
import { companyUsage } from "../state";
import { USAGE_KINDS } from "../state/company-usage";
import type { TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guard } from "./errors";

const Output = z.object({
  plan: z.enum(PLAN_NAMES),
  plan_name: z.string(),
  month: z.string().describe("The calendar month the numbers are for, YYYY-MM, in UTC."),
  resets_on: z.string().describe("The day everything starts from zero again, YYYY-MM-DD, in UTC."),
  usage: z.array(
    z.object({
      kind: z.enum(USAGE_KINDS),
      used: z.number().int(),
      limit: z.number().int(),
    }),
  ),
  ends_on: z.string().nullable().describe("YYYY-MM-DD when the plan was cancelled and ends on that day, after which the company is on Free. Otherwise null."),
  payment_failed: z.boolean().describe("true when the last payment failed. The company keeps its plan while Stripe tries again."),
});

/** The company's plan and what it has used this month. Any member may see it, and it never uses up a call. */
export function registerGetMyPlan(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "Plan and usage",
      description:
        "Show the user's company's plan (Free, Pro or Team) and how much of it is used this month: tool calls, report years and imported rows, with their limits. " +
        "Use it for questions like 'which plan are we on', 'how much do we have left', or 'did the upgrade work'. It doesn't count towards the limit. " +
        "It only shows the plan. When the user asks to change to a bigger one, use upgrade_plan.",
      inputSchema: z.strictObject({}),
      outputSchema: Output,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("plan-usage") } },
    },
    guard("get_my_plan", async () => {
      const [saved, used] = await Promise.all([forCatalog(ctx, (db) => readPlan(db, ctx.orgId), { readOnly: true }), companyUsage(ctx).read()]);
      const { name, ...limits } = PLANS[saved.plan];
      const usage = USAGE_KINDS.map((kind) => ({ kind, used: used[kind], limit: limits[kind] }));
      const result = {
        plan: saved.plan,
        plan_name: name,
        month: used.month,
        resets_on: resetsOn(used.month),
        usage,
        ends_on: saved.cancelsAt?.toISOString().slice(0, 10) ?? null,
        payment_failed: saved.status === "past_due",
      };
      const text = [
        `The company is on the ${name} plan. Used in ${monthName(used.month)}:`,
        ...usage.map((u) => `- ${u.used.toLocaleString("en-US")} of ${amountOf(u.kind, u.limit)}`),
        `Everything starts from zero on ${dayName(result.resets_on)} (UTC).`,
        ...(result.ends_on ? [`The plan was cancelled and ends on ${dayName(result.ends_on)}. After that the company is on Free.`] : []),
        ...(result.payment_failed ? ["The last payment failed. An admin should check the card on the company's plans page."] : []),
      ].join("\n");
      return { content: [{ type: "text" as const, text }], structuredContent: result };
    }),
  );
}
