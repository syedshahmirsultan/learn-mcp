import type Stripe from "stripe";
import { recordAudit } from "../audit";
import { forCatalog } from "../db/tenant";
import type { TenantContext } from "../tenant";
import { oneLine } from "../untrusted";
import { PLANS, PORTAL_APP, type PaidPlan } from "./plans";
import { readPlan, saveCheckout, unfinishedCheckouts } from "./store";
import { stripeClient } from "./stripe";

/** A reason the person can act on, as opposed to something that broke. */
export class BillingRefused extends Error {}

/**
 * Makes a Stripe Checkout session for the caller's company and returns the link
 * to Stripe's page. The caller has checked that they are a manager.
 *
 * The session is saved with the company BEFORE the link is given to anybody.
 * So a payment can't exist whose company we don't know. Nothing about the
 * company is sent along for the webhook to read back: our own record decides.
 */
export async function startCheckout(ctx: TenantContext, plan: PaidPlan, baseUrl: string, companyName: string): Promise<string> {
  const stripe = stripeClient();
  const { current, unfinished } = await forCatalog(ctx, async (db) => ({ current: await readPlan(db, ctx.orgId), unfinished: await unfinishedCheckouts(db, ctx.orgId) }), { readOnly: true });
  if (current.plan !== "free") throw new BillingRefused(`Your company already has the ${PLANS[current.plan].name} plan. Change or cancel it under "Manage payment".`);
  await closeUnfinished(stripe, unfinished);

  const price = await priceOf(stripe, plan);
  const session = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price, quantity: 1 }],
    // A company that paid before stays the same customer at Stripe.
    ...(current.customerId && { customer: current.customerId }),
    // These pages change nothing. Only the webhook does.
    success_url: `${baseUrl}/plans?paid=1`,
    cancel_url: `${baseUrl}/plans`,
    // So a manager of two companies sees which one they are paying for.
    custom_text: { submit: { message: `This is the ${PLANS[plan].name} plan for ${companyName}.` } },
  });
  try {
    await forCatalog(ctx, async (db) => {
      await saveCheckout(db, ctx.orgId, { id: session.id, userId: ctx.userId, plan });
      await recordAudit(db, ctx.orgId, { by: ctx, action: `billing: checkout for ${plan}`, result: "ok" });
    });
  } catch (err) {
    // Nobody has the link, but close it all the same.
    await stripe.checkout.sessions.expire(session.id).catch(() => {});
    throw err;
  }
  if (!session.url) throw new Error("Stripe made a session without a link");
  return session.url;
}

/** The name on Stripe's page. Somebody typed it, so it goes there as one short line. */
export async function companyName(authDb: D1Database, ctx: TenantContext): Promise<string> {
  const row = await authDb.prepare("SELECT name FROM organization WHERE id = ?1").bind(ctx.orgId).first<{ name: string }>();
  return oneLine(row?.name ?? "your company", 80);
}

/** Closes the company's earlier links, so two open tabs can't both be paid. */
async function closeUnfinished(stripe: Stripe, ids: string[]): Promise<void> {
  for (const session of await Promise.all(ids.map((id) => stripe.checkout.sessions.retrieve(id)))) {
    if (session.status === "complete") throw new BillingRefused("Your company has just paid, and the plan changes as soon as Stripe confirms it. Wait a minute and load this page again.");
    // If it was paid in this very moment, Stripe refuses and so do we.
    if (session.status === "open") await stripe.checkout.sessions.expire(session.id);
  }
}

/** The plan's price at Stripe, which must be the one our page shows. */
async function priceOf(stripe: Stripe, plan: PaidPlan): Promise<string> {
  const product = await stripe.products.retrieve(PLANS[plan].productId, { expand: ["default_price"] });
  const price = product.default_price;
  if (!price || typeof price === "string" || price.unit_amount !== PLANS[plan].usd * 100 || price.currency !== "usd" || price.recurring?.interval !== "month") {
    throw new Error(`The price of ${plan} at Stripe isn't the one in src/billing/plans.ts. Run scripts/stripe-setup.ts.`);
  }
  return price.id;
}

/** A link to Stripe's own page, where the company changes its card, switches plan or cancels. */
export async function openPortal(ctx: TenantContext, baseUrl: string): Promise<string> {
  const stripe = stripeClient();
  const { customerId } = await forCatalog(ctx, (db) => readPlan(db, ctx.orgId), { readOnly: true });
  if (!customerId) throw new BillingRefused("Your company has never paid, so there is nothing to manage yet.");
  const settings = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = settings.data.find((c) => c.metadata?.app === PORTAL_APP);
  if (!ours) throw new Error("Stripe's customer page isn't set up. Run scripts/stripe-setup.ts.");
  const session = await stripe.billingPortal.sessions.create({ customer: customerId, configuration: ours.id, return_url: `${baseUrl}/plans` });
  return session.url;
}
