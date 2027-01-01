import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaidPlan } from "../src/billing/plans";
import { withDb } from "../src/db/client";
import { companyOfCheckoutSession, companyOfSubscription, forCatalog, forService } from "../src/db/tenant";
import { asService } from "../src/tenant/service";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { checkoutDone, deliver, fakeStripe, stripeEvent } from "./stripe";

// Stripe's webhook (src/billing/webhook.ts): the only thing that changes a plan.

let a: TestUser;
let b: TestUser;
let stripe: ReturnType<typeof fakeStripe>;
/** What the server logged as an error. */
let logged: unknown[][];

beforeAll(async () => void ([a, b] = await Promise.all([signUpTestUser("Payer A", "free"), signUpTestUser("Payer B", "free")])), 60_000);
beforeEach(async () => {
  stripe = fakeStripe();
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args) => void logged.push(args));
  await withOwnerDb((db) => db.query("DELETE FROM company_plans WHERE org_id = ANY($1)", [[a.orgId, b.orgId]]));
  await withOwnerDb((db) => db.query("DELETE FROM checkout_sessions WHERE org_id = ANY($1)", [[a.orgId, b.orgId]]));
});
afterEach(() => void vi.restoreAllMocks());

let n = 0;
/** A Checkout session this server recorded for the company. */
async function recorded(who: TestUser, plan: PaidPlan = "pro") {
  const id = `cs_test_${crypto.randomUUID()}_${++n}`;
  await withOwnerDb((db) => db.query("INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, $4)", [id, who.orgId, who.userId, plan]));
  return id;
}
const planOf = async (who: TestUser) =>
  (await withOwnerDb((db) => db.query("SELECT plan, status, stripe_subscription_id AS sub, cancels_at FROM company_plans WHERE org_id = $1", [who.orgId]))).rows[0] as { plan: string; status: string; sub: string; cancels_at: Date | null } | undefined;
const eventsWith = async (id: string) => (await withOwnerDb((db) => db.query("SELECT org_id FROM stripe_events WHERE event_id = $1", [id]))).rows;

/** The company has paid for the plan, and the webhook has said so. */
async function paid(who: TestUser, plan: PaidPlan = "pro") {
  const session = await recorded(who, plan);
  const subscription = stripe.pay(session, plan);
  const event = checkoutDone(session, subscription.id);
  expect((await deliver(event)).status).toBe(200);
  return { session, subscription, event };
}

describe("who sent it", () => {
  it.each([
    ["another signing key", { signingKey: "whsec_somebody-else" }],
    ["a body changed on the way", { change: (body: string) => body.replace("checkout.session", "checkout.Session") }],
    ["a copy of an old request", { signedAt: Math.floor(Date.now() / 1000) - 600 }],
  ])("refuses %s, and changes nothing", async (_what, how) => {
    const session = await recorded(a);
    const event = checkoutDone(session, stripe.pay(session, "pro").id);
    expect((await deliver(event, how)).status).toBe(400);
    expect(await planOf(a)).toBeUndefined();
    expect(await eventsWith(event.id)).toEqual([]);
  });

  it("refuses a message with no signature, and a GET", async () => {
    const url = "http://localhost:8787/api/stripe/webhook";
    expect((await exports.default.fetch(url, { method: "POST", body: "{}" })).status).toBe(400);
    expect((await exports.default.fetch(url)).status).toBe(405);
  });
});

describe("which company", { timeout: 120_000 }, () => {
  it("is the one our record names, whatever the message says", async () => {
    const session = await recorded(a);
    const subscription = stripe.pay(session, "team");
    // Everything in it that a sender could fill in points at company B.
    const event = checkoutDone(session, subscription.id, { metadata: { org_id: b.orgId, orgId: b.orgId }, client_reference_id: b.orgId, customer_email: "b@example.com" });
    expect((await deliver(event)).status).toBe(200);
    expect(await planOf(a)).toMatchObject({ plan: "team", status: "active", sub: subscription.id });
    expect(await planOf(b)).toBeUndefined();
    expect(await eventsWith(event.id)).toEqual([{ org_id: a.orgId }]);
  });

  it("is nobody for a session we never made, even if it names a company", async () => {
    const event = checkoutDone("cs_test_not_ours", stripe.pay("cs_test_not_ours", "team").id, { metadata: { org_id: a.orgId }, client_reference_id: a.orgId });
    const res = await deliver(event);
    expect([res.status, await res.text()]).toEqual([200, "Not ours"]);
    expect(await planOf(a)).toBeUndefined();
  });

  it("a company's event never touches another company's plan", async () => {
    await paid(b, "team");
    const { subscription } = await paid(a, "pro");
    subscription.status = "canceled";
    expect((await deliver(stripeEvent("customer.subscription.deleted", subscription))).status).toBe(200);
    expect((await planOf(a))?.plan).toBe("free");
    expect((await planOf(b))?.plan).toBe("team");
  });

  it("the lookup returns the company for one exact ID, and its caller still sees no row", async () => {
    const { session, subscription } = await paid(a);
    expect(await companyOfCheckoutSession(session)).toBe(a.orgId);
    expect(await companyOfSubscription(subscription.id)).toBe(a.orgId);
    for (const id of ["", "%", "cs_test_", "' OR true --"]) {
      expect(await companyOfCheckoutSession(id)).toBeNull();
      expect(await companyOfSubscription(id)).toBeNull();
    }
    await withDb(env.HYPERDRIVE.connectionString, async (db) => {
      for (const table of ["checkout_sessions", "company_plans"]) expect((await db.query(`SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
    });
  });
});

describe("the same event again, and events out of order", { timeout: 180_000 }, () => {
  it("handles an event once, also when two copies come at the same time", async () => {
    const session = await recorded(a);
    const event = checkoutDone(session, stripe.pay(session, "pro").id);
    const answers = await Promise.all([deliver(event), deliver(event)]);
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect((await Promise.all(answers.map((r) => r.text()))).sort()).toEqual(["Handled before", "Saved"]);
    expect(await (await deliver(event)).text()).toBe("Handled before");
    expect(await eventsWith(event.id)).toHaveLength(1);
    expect((await planOf(a))?.plan).toBe("pro");
  });

  it("an old event that arrives late doesn't bring back the old plan", async () => {
    const { subscription } = await paid(a, "team");
    const old = stripeEvent("customer.subscription.updated", structuredClone(subscription), { created: Math.floor(Date.now() / 1000) - 120 });
    subscription.status = "canceled";
    await deliver(stripeEvent("customer.subscription.deleted", subscription));
    expect((await planOf(a))?.plan).toBe("free");
    // It says "active, Team", and it is really from Stripe.
    expect((await deliver(old)).status).toBe(200);
    expect(await planOf(a)).toMatchObject({ plan: "free", status: "canceled" });
  });

  it("two different events at once: the plan that stays is today's", async () => {
    const { subscription } = await paid(a, "pro");
    // The plan changes at Stripe while the first event is being handled.
    stripe.onRead = async () => {
      stripe.onRead = async () => {};
      await new Promise((r) => setTimeout(r, 500));
      subscription.items.data[0].price.product = "learn-mcp-step-20-team";
    };
    const first = deliver(stripeEvent("customer.subscription.updated", structuredClone(subscription)));
    await new Promise((r) => setTimeout(r, 250));
    const second = deliver(stripeEvent("customer.subscription.updated", structuredClone(subscription)));
    expect((await Promise.all([first, second])).map((r) => r.status)).toEqual([200, 200]);
    expect((await planOf(a))?.plan).toBe("team");
  });

  it("a subscription's event before its checkout is asked for again, then counts", async () => {
    const session = await recorded(a);
    const subscription = stripe.pay(session, "pro");
    const early = stripeEvent("customer.subscription.updated", subscription);
    expect((await deliver(early)).status).toBe(503);
    expect(await eventsWith(early.id)).toEqual([]);
    await deliver(checkoutDone(session, subscription.id));
    expect((await deliver(early)).status).toBe(200);
    // One that stays unknown belongs to another program. Stripe need not send it for days.
    const foreign = stripeEvent("customer.subscription.updated", { ...subscription, id: "sub_foreign" }, { created: Math.floor(Date.now() / 1000) - 7200 });
    expect((await deliver(foreign)).status).toBe(200);
  });

  it("a failure halfway saves nothing, so Stripe's next try works", async () => {
    const session = await recorded(a);
    const event = checkoutDone(session, stripe.pay(session, "pro").id);
    stripe.down = true;
    expect((await deliver(event)).status).toBe(500);
    expect(await planOf(a)).toBeUndefined();
    expect(await eventsWith(event.id)).toEqual([]);
    stripe.down = false;
    expect(await (await deliver(event)).text()).toBe("Saved");
    expect((await planOf(a))?.plan).toBe("pro");
  });
});

describe("what the company gets", { timeout: 180_000 }, () => {
  it.each([
    ["past_due", "pro"],
    ["unpaid", "free"],
    ["paused", "free"],
    ["incomplete_expired", "free"],
  ])("%s: %s", async (status, plan) => {
    const { subscription } = await paid(a, "pro");
    subscription.status = status;
    await deliver(stripeEvent("customer.subscription.updated", subscription));
    expect(await planOf(a)).toMatchObject({ plan, status });
  });

  it("cancelled but paid until the end of the month: the plan, and the day it ends", async () => {
    const { subscription } = await paid(a, "team");
    subscription.cancel_at = subscription.items.data[0].current_period_end;
    await deliver(stripeEvent("customer.subscription.updated", subscription));
    const now = await planOf(a);
    expect(now?.plan).toBe("team");
    expect(now?.cancels_at?.getTime()).toBe(subscription.cancel_at * 1000);
  });

  it("two subscriptions paid at once: the bigger plan, and a line in the log", async () => {
    await paid(a, "team");
    await paid(a, "pro");
    expect((await planOf(a))?.plan).toBe("team");
    expect(logged).toContainEqual([expect.stringContaining("more than one subscription"), expect.objectContaining({ orgId: a.orgId })]);
  });

  it("a product that is none of our plans gives nothing and is tried again", async () => {
    const session = await recorded(a);
    const subscription = stripe.pay(session, "pro");
    subscription.items.data[0].price.product = "prod_something_else";
    expect((await deliver(checkoutDone(session, subscription.id))).status).toBe(500);
    expect(await planOf(a)).toBeUndefined();
  });

  it("writes the change in the audit log, as the billing service", async () => {
    await paid(a, "pro");
    const { rows } = await withOwnerDb((db) => db.query("SELECT actor_type, actor, action, result FROM audit_log WHERE org_id = $1 ORDER BY id DESC LIMIT 1", [a.orgId]));
    expect(rows).toEqual([{ actor_type: "service", actor: "billing", action: "billing: free to pro", result: "ok" }]);
  });
});

describe("nothing else can change a plan", { timeout: 120_000 }, () => {
  async function refused(db: Client, sql: string) {
    await db.query("SAVEPOINT attempt");
    await expect(db.query(sql), sql).rejects.toThrow(/permission denied/);
    await db.query("ROLLBACK TO SAVEPOINT attempt");
  }

  it("the server's ordinary role can't give a plan, say a checkout was paid, or touch Stripe's events", async () => {
    const { session } = await paid(a);
    await forCatalog(a, async (db) => {
      await refused(db, "UPDATE company_plans SET plan = 'team'");
      await refused(db, "INSERT INTO company_plans (org_id, plan) VALUES ('x', 'free')");
      await refused(db, "DELETE FROM company_plans");
      await refused(db, `UPDATE checkout_sessions SET subscription_id = 'sub_x', completed_at = now() WHERE session_id = '${session}'`);
      await refused(db, "INSERT INTO checkout_sessions (session_id, org_id, user_id, plan, completed_at) VALUES ('cs_x', 'x', 'u', 'pro', now())");
      await refused(db, "SELECT * FROM stripe_events");
      await refused(db, "DELETE FROM stripe_events");
    });
  });

  it("the billing service can't move a checkout to another company, and sees only its own", async () => {
    await paid(b);
    await recorded(a);
    await forService(asService("billing", { orgId: a.orgId, requestId: "test" }), async (db) => {
      await refused(db, `UPDATE checkout_sessions SET org_id = '${b.orgId}'`);
      await refused(db, "DELETE FROM stripe_events");
      expect((await db.query("SELECT DISTINCT org_id FROM checkout_sessions")).rows).toEqual([{ org_id: a.orgId }]);
      expect((await db.query("SELECT 1 FROM company_plans")).rowCount).toBe(0);
    });
  });
});
