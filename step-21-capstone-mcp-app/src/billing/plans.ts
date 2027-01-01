/**
 * THE THREE PLANS. One list, used by the Checkout code, the
 * /plans page and scripts/stripe-setup.ts, so a price is written down once.
 *
 * productId is the product's ID at Stripe. The setup script chooses it, so it
 * is the same in every Stripe account and there is no ID to copy. A plan is
 * recognised by its product, not its price: when the price changes, a company
 * that still pays the old one keeps its plan.
 *
 * Why these prices and limits: NOTES.md, Part 4, "The price". After a change,
 * run npm run stripe:setup again: checkout refuses a price that Stripe and this
 * list don't agree on.
 */
export const PLANS = {
  free: { name: "Free", usd: 0, toolCalls: 100 },
  pro: { name: "Pro", usd: 5, toolCalls: 1_000, productId: "learn-mcp-step-21-pro" },
  team: { name: "Team", usd: 12, toolCalls: 5_000, productId: "learn-mcp-step-21-team" },
} as const;

export type PlanName = keyof typeof PLANS;
export type PaidPlan = Exclude<PlanName, "free">;
export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PaidPlan[];
/** From the smallest to the largest. */
export const PLAN_NAMES = ["free", ...PAID_PLANS] as const;

/** The page where a signed-in manager chooses a plan (src/auth/pages.ts). */
export const PLANS_PAGE = "/plans";

/** Marks our own settings of Stripe's customer page, among others in the same account. */
export const PORTAL_APP = "learn-mcp-step-21";

/** Where Stripe sends its events, and which ones we ask for. */
export const WEBHOOK_PATH = "/api/stripe/webhook";
export const WEBHOOK_EVENTS = ["checkout.session.completed", "customer.subscription.updated", "customer.subscription.deleted"] as const;
