import type Stripe from "stripe";
import { recordAudit } from "../audit";
import { companyOfCheckoutSession, companyOfSubscription, forService } from "../db/tenant";
import { describeError } from "../redact";
import { asService } from "../tenant/service";
import { PAID_PLANS, PLANS, type PaidPlan } from "./plans";
import { completeCheckout, lockPlan, savePlan, subscriptionsOf, takeEvent, type CompanyPlan } from "./store";
import { BillingNotSetUp, stripeClient, verifiedEvent } from "./stripe";

/**
 * POST /api/stripe/webhook: the only thing that changes a company's plan.
 *
 * 1. Check Stripe's signature.
 * 2. Find the company from OUR record of the Checkout session, never from
 *    anything in the message. A narrow lookup returns the company and no more.
 * 3. As that company, in one transaction: note the event's ID (a second copy
 *    stops here), lock the plan, ask Stripe for the subscription as it is NOW,
 *    and save that.
 *
 * WHY STEP 3 ASKS STRIPE. Events can arrive in any order, and Stripe says not
 * to sort them by their time, which is only exact to the second. So an event
 * here only means "something changed". Whichever one comes last, the plan that
 * is saved is today's, and an old event can't bring back an old plan.
 *
 * Any answer but 2xx makes Stripe send the event again, for up to three days.
 * The event's ID is saved together with the plan or not at all, so a failure
 * halfway leaves nothing behind and the next try starts fresh.
 */
export async function handleStripeWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") return answer(405, "POST only");
  const requestId = crypto.randomUUID();
  let event: Stripe.Event | null = null;
  try {
    event = await verifiedEvent(request);
    if (!event) return answer(400, "The signature doesn't match");
    return await handleEvent(event, requestId);
  } catch (err) {
    console.error("stripe event not handled", { eventId: event?.id, type: event?.type, requestId, error: describeError(err) });
    return err instanceof BillingNotSetUp ? answer(503, "Billing is not set up") : answer(500, "Not handled, send it again");
  }
}

const answer = (status: number, text: string) => new Response(text, { status });
const idOf = (ref: string | { id: string } | null) => (typeof ref === "string" ? ref : (ref?.id ?? null));

/** How long an event about a subscription we don't know is asked for again. */
const UNKNOWN_FOR_SECONDS = 3600;

async function handleEvent(event: Stripe.Event, requestId: string): Promise<Response> {
  let orgId: string | null;
  let checkout: { sessionId: string; subscriptionId: string } | undefined;

  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      const subscriptionId = idOf(session.subscription);
      orgId = await companyOfCheckoutSession(session.id);
      // Not made by this server: another program can use the same Stripe account.
      if (!orgId || !subscriptionId) return answer(200, "Not ours");
      checkout = { sessionId: session.id, subscriptionId };
      break;
    }
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      orgId = await companyOfSubscription(event.data.object.id);
      if (!orgId) {
        // It may be ahead of its checkout.session.completed: ask for it again.
        // After an hour it is another program's. (If it is ours after all, the
        // late checkout event reads the subscription as it is by then.)
        const young = Date.now() / 1000 - event.created < UNKNOWN_FOR_SECONDS;
        return young ? answer(503, "Subscription not known yet, send it again") : answer(200, "Not ours");
      }
      break;
    }
    default:
      return answer(200, "Not used here");
  }

  const stripe = stripeClient();
  const company = orgId;
  const who = asService("billing", { orgId: company, requestId });
  const outcome = await forService(who, async (db) => {
    if (!(await takeEvent(db, company, event))) return "Handled before";
    const before = await lockPlan(db, company);
    if (checkout) await completeCheckout(db, company, checkout.sessionId, checkout.subscriptionId);

    // Read AFTER the lock: of two events at once, the second reads what is true after the first.
    const ids = await subscriptionsOf(db, company);
    const subscriptions = await Promise.all(ids.map((id) => stripe.subscriptions.retrieve(id)));
    if (subscriptions.filter(gives).length > 1) console.error("company pays for more than one subscription: cancel one in Stripe", { orgId: company, requestId });

    const after = planFrom(subscriptions);
    await savePlan(db, company, after);
    if (after.plan !== before.plan) await recordAudit(db, company, { by: who, action: `billing: ${before.plan} to ${after.plan}`, result: "ok" });
    return "Saved";
  });
  return answer(200, outcome);
}

/**
 * Does this subscription give its plan? past_due does: the last payment failed
 * and Stripe is still trying (the owner's decision, plan.md, section 7). One
 * that was cancelled but is paid until the end of the month is still "active".
 * Everything else (unpaid, canceled, incomplete, paused) means Free.
 */
const gives = (s: Stripe.Subscription) => ["active", "trialing", "past_due"].includes(s.status);

function paidPlanOf(s: Stripe.Subscription): PaidPlan {
  const products = s.items.data.map((item) => idOf(item.price.product));
  const plan = PAID_PLANS.find((name) => products.includes(PLANS[name].productId));
  // Never guess what somebody paid for. Stripe sends the event again, and the log says so.
  if (!plan) throw new Error("A subscription has a product that is none of our plans");
  return plan;
}

/** The best plan that the company's subscriptions give, or Free with the newest one's details. */
export function planFrom(subscriptions: Stripe.Subscription[]): CompanyPlan {
  const paid = subscriptions.filter(gives).map((s) => ({ s, plan: paidPlanOf(s) }));
  const best = paid.find((p) => p.plan === "team") ?? paid[0];
  const s = best?.s ?? subscriptions[0];
  const date = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000) : null);
  return {
    plan: best?.plan ?? "free",
    status: s?.status ?? null,
    customerId: s ? idOf(s.customer) : null,
    subscriptionId: s?.id ?? null,
    periodEnd: date(s?.items.data[0]?.current_period_end),
    cancelsAt: date(s?.cancel_at),
  };
}
