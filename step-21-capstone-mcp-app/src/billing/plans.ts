/**
 * THE THREE PLANS (plan.md, section 1). One list, used by the Checkout code, the
 * /plans page and scripts/stripe-setup.ts, so a price is written down once.
 *
 * productId is the product's ID at Stripe. The setup script chooses it, so it
 * is the same in every Stripe account and there is no ID to copy. A plan is
 * recognised by its product, not its price: when the price changes, a company
 * that still pays the old one keeps its plan.
 */
export const PLANS = {
  free: { name: "Free", usd: 0, toolCalls: 100, reportYears: 1, importedRows: 100 },
  pro: { name: "Pro", usd: 29, toolCalls: 2_000, reportYears: 10, importedRows: 5_000, productId: "learn-mcp-step-21-pro" },
  team: { name: "Team", usd: 99, toolCalls: 10_000, reportYears: 50, importedRows: 25_000, productId: "learn-mcp-step-21-team" },
} as const;

export type PlanName = keyof typeof PLANS;
export type PaidPlan = Exclude<PlanName, "free">;
export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PaidPlan[];
/** From the smallest to the largest. */
export const PLAN_NAMES = ["free", ...PAID_PLANS] as const;
export const isLower = (plan: PlanName, than: PlanName): boolean => PLAN_NAMES.indexOf(plan) < PLAN_NAMES.indexOf(than);

/** The page where a signed-in admin chooses a plan (src/auth/pages.ts). */
export const PLANS_PAGE = "/plans";

/** Marks our own settings of Stripe's customer page, among others in the same account. */
export const PORTAL_APP = "learn-mcp-step-21";

/** Where Stripe sends its events, and which ones we ask for. */
export const WEBHOOK_PATH = "/api/stripe/webhook";
export const WEBHOOK_EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"] as const;
