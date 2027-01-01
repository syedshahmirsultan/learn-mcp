import { env, exports } from "cloudflare:workers";
import Stripe from "stripe";
import { vi } from "vitest";
import { PAID_PLANS, PLANS, PORTAL_APP, type PaidPlan } from "../src/billing/plans";

/**
 * A pretend Stripe, in place of the network. It keeps sessions and
 * subscriptions as Stripe would have them NOW, so a test can change one and
 * then send events about it in any order.
 */
let n = 0;
const next = (kind: string) => `${kind}_test_${crypto.randomUUID().slice(0, 8)}_${++n}`;

export interface FakeSubscription {
  id: string;
  status: string;
  customer: string;
  cancel_at: number | null;
  items: { data: { current_period_end: number; price: { product: string } }[] };
}

export function fakeStripe() {
  const sessions = new Map<string, { id: string; status: string; url: string }>();
  const subscriptions = new Map<string, FakeSubscription>();
  const calls: { method: string; path: string; form: URLSearchParams }[] = [];
  const state = {
    sessions,
    subscriptions,
    calls,
    /** What the products cost at Stripe, in cents. */
    cents: { pro: PLANS.pro.usd * 100, team: PLANS.team.usd * 100 } as Record<PaidPlan, number>,
    /** True: Stripe is down. */
    down: false,
    /** Runs while a subscription is being read, for tests about timing. */
    onRead: async (): Promise<void> => {},
    /** What a payment on Stripe's page does: the session is complete and a subscription exists. */
    pay(sessionId: string, plan: PaidPlan) {
      const session = sessions.get(sessionId);
      if (session) session.status = "complete";
      const s: FakeSubscription = { id: next("sub"), status: "active", customer: next("cus"), cancel_at: null, items: { data: [{ current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400, price: { product: PLANS[plan].productId } }] } };
      subscriptions.set(s.id, s);
      return s;
    },
  };

  const respond = async (method: string, path: string, form: URLSearchParams): Promise<Response> => {
    if (state.down) return Response.json({ error: { type: "api_error", message: "down" } }, { status: 400 });
    const [, , a, b, c] = path.split("/");
    if (a === "products") {
      const plan = PAID_PLANS.find((p) => PLANS[p].productId === b)!;
      return Response.json({ id: b, default_price: { id: `price_${plan}`, unit_amount: state.cents[plan], currency: "usd", recurring: { interval: "month" } } });
    }
    if (a === "subscriptions") {
      await state.onRead();
      const s = subscriptions.get(b);
      return s ? Response.json(s) : Response.json({ error: { type: "invalid_request_error", code: "resource_missing", message: "No such subscription" } }, { status: 404 });
    }
    if (a === "checkout" && !c) {
      const id = next("cs");
      const session = { id, status: "open", url: `https://checkout.stripe.com/c/${id}` };
      sessions.set(id, session);
      return Response.json(session);
    }
    if (a === "checkout") {
      const session = sessions.get(c)!;
      if (path.endsWith("/expire")) session.status = "expired";
      return Response.json(session);
    }
    if (path === "/v1/billing_portal/configurations") return Response.json({ object: "list", has_more: false, data: [{ id: "bpc_other", metadata: {} }, { id: "bpc_ours", metadata: { app: PORTAL_APP } }] });
    if (path === "/v1/billing_portal/sessions") return Response.json({ url: `https://billing.stripe.com/p/${form.get("customer")}` });
    throw new Error(`The pretend Stripe doesn't know ${method} ${path}`);
  };

  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== "api.stripe.com") return realFetch(input, init);
    const form = new URLSearchParams(typeof init?.body === "string" ? init.body : init?.body ? new TextDecoder().decode(init.body as Uint8Array) : "");
    calls.push({ method: init?.method ?? "GET", path: url.pathname, form });
    return respond(init?.method ?? "GET", url.pathname, form);
  });
  return state;
}

const WEBHOOK = "http://localhost:8787/api/stripe/webhook";

/** An event as Stripe words it. `created` is in seconds. */
export const stripeEvent = (type: string, object: object, { id = next("evt"), created = Math.floor(Date.now() / 1000) } = {}) => ({ id, object: "event", type, created, livemode: false, data: { object } });
export const checkoutDone = (sessionId: string, subscriptionId: string, extra: object = {}) =>
  stripeEvent("checkout.session.completed", { id: sessionId, object: "checkout.session", mode: "subscription", subscription: subscriptionId, ...extra });

/** Sends an event to the webhook, signed as Stripe does unless the test says otherwise. */
export async function deliver(event: object, { signingKey = env.STRIPE_WEBHOOK_SECRET, signedAt, change = (body: string) => body }: { signingKey?: string; signedAt?: number; change?: (body: string) => string } = {}): Promise<Response> {
  const payload = JSON.stringify(event);
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret: signingKey, timestamp: signedAt, cryptoProvider: Stripe.createSubtleCryptoProvider() });
  return exports.default.fetch(WEBHOOK, { method: "POST", headers: { "Stripe-Signature": signature }, body: change(payload) });
}
