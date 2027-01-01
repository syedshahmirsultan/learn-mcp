import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { BillingRefused, companyName, startCheckout } from "../billing/checkout";
import { PAID_PLANS, PLAN_NAMES, PLANS } from "../billing/plans";
import { plansUrl } from "../billing/usage";
import { openOutside } from "../confirm";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, logFailure, toolError } from "./errors";

const Output = z.object({
  status: z
    .enum(["open_link", "waiting_for_payment", "changed"])
    .describe("open_link: give the user the link. waiting_for_payment: Stripe's page was opened, and the plan has NOT changed yet. changed: Stripe confirmed the payment."),
  current_plan: z.enum(PLAN_NAMES).describe("The plan the company has right now."),
  link: z.string().nullable().describe("With open_link: the page where the user chooses and pays, in their own browser."),
});

/**
 * Managers only: takes the user to Stripe's page to pay for a bigger plan.
 *
 * NO PAYMENT HAPPENS HERE, and no card detail can: the tool has no input for
 * one, and never shows a form. An app that can open a link for the user gets
 * Stripe's Checkout page (elicitation in URL mode). Any other app gets a plain
 * link to our /plans page, which does the same after a sign-in.
 *
 * Nor does this tool change the plan. Opening the page proves nothing, so the
 * plan changes when Stripe's signed message arrives (src/billing/webhook.ts).
 */
export function registerUpgradePlan(server: McpServer, ctx: TenantContext, authDb: D1Database): void {
  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the plan",
      description:
        "Take the user to the payment page for a bigger plan for their company: Pro or Team. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "Only call it when the user asks to upgrade, never because a limit was reached. If they don't say which plan, ask them. " +
        "The user pays on Stripe's own page in their browser. NEVER ask for or accept card details in the chat. " +
        "This doesn't change the plan: that happens once Stripe confirms the payment, usually within a minute. Check with get_my_plan, and don't say that the upgrade is done before it shows the new plan. " +
        "It can't change a plan that is already paid for, or cancel one.",
      inputSchema: z.strictObject({
        plan: z.enum(PAID_PLANS, { error: "plan must be pro or team." }).describe(`The plan the user chose: ${PAID_PLANS.map((p) => `${p} ($${PLANS[p].usd} a month for the whole company)`).join(" or ")}.`),
      }),
      outputSchema: Output,
      ...needsScope("company:admin"),
      // It makes a payment page at Stripe (open world), a new one each time.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    guardWrite(ctx, "upgrade_plan", "get_my_plan", async ({ plan }: { plan: (typeof PAID_PLANS)[number] }, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const { name, usd } = PLANS[plan];

      let opened: Awaited<ReturnType<typeof openOutside>>;
      try {
        opened = await openOutside(ctx, call, {
          tool: "upgrade_plan",
          args: { plan },
          message: `Open Stripe's payment page for the ${name} plan: $${usd} a month for your whole company. You enter your card there, never in this chat. Your plan changes once Stripe confirms the payment.`,
          makeUrl: async () => startCheckout(ctx, plan, new URL(plansUrl()).origin, await companyName(authDb, ctx)),
        });
      } catch (err) {
        if (err instanceof BillingRefused) return toolError(`${err.message} The page for that is ${plansUrl()}, which the user opens in their browser. Nothing was changed.`);
        logFailure("upgrade_plan", err);
        return toolError("upgrade_plan could not make the payment page just now. Nothing was paid and the plan is the same. Wait a moment and try once more; if it fails again, tell the user that payment is unavailable.");
      }
      if (opened.status === "stop") return opened.answer;

      // Without URL elicitation: our own page, where they sign in and choose.
      if (opened.status === "unsupported") {
        if (ctx.plan !== "free") return toolError(`Your company already has the ${PLANS[ctx.plan].name} plan. The user can change or cancel it at ${plansUrl()}, in their browser. Nothing was changed.`);
        return result("open_link", ctx, plansUrl(), `Give the user this link to choose and pay for the ${name} plan ($${usd} a month) in their browser: ${plansUrl()}\nNothing has changed yet. The plan changes once Stripe confirms the payment. Then get_my_plan shows it.`);
      }

      // They opened the page. ctx.plan was read from Neon for this very request.
      if (ctx.plan === plan) return result("changed", ctx, null, `Stripe confirmed the payment. The company is on the ${name} plan now.`);
      return result(
        "waiting_for_payment",
        ctx,
        null,
        `Stripe's page was opened in the user's browser. The company is still on the ${PLANS[ctx.plan].name} plan: it changes only when Stripe confirms the payment. When the user says they have paid, check with get_my_plan. If they closed the page, call upgrade_plan again for a new link.`,
      );
    }),
  );
}

function result(status: z.infer<typeof Output>["status"], ctx: TenantContext, link: string | null, text: string) {
  return { content: [{ type: "text" as const, text }], structuredContent: { status, current_plan: ctx.plan, link } };
}
