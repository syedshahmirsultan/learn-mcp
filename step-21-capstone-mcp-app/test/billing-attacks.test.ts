import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaidPlan } from "../src/billing/plans";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { limitOf, setUsage, usageOf } from "./plans";
import { callTool, rpc } from "./rpc";
import { checkoutDone, deliver, fakeStripe, stripeEvent } from "./stripe";

/**
 * THE BILLING ATTACKS: billing isn't done until all of these pass. Each goes in
 * where an attacker or bad luck would: the /mcp endpoint, the signed webhook
 * and the plans page. Only Stripe is pretended
 * (test/stripe.ts). The smaller tests are in billing-webhook, billing-checkout
 * and plan-limits.
 */
const BASE = "http://localhost:8787";
const LINKS = { elicitation: { form: {}, url: {} } };
let a: TestUser; // the manager of company A
let b: TestUser; // the manager of company B
let stripe: ReturnType<typeof fakeStripe>;

beforeAll(async () => {
  [a, b] = await Promise.all([signUpTestUser("Company A", "free"), signUpTestUser("Company B", "free")]);
}, 180_000);
beforeEach(async () => {
  stripe = fakeStripe();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  for (const table of ["company_plans", "checkout_sessions"]) await withOwnerDb((db) => db.query(`DELETE FROM ${table} WHERE org_id = ANY($1)`, [[a.orgId, b.orgId]]));
});
afterEach(() => void vi.restoreAllMocks());

const upgrade = (who: TestUser, plan: PaidPlan) => rpc(1, "tools/call", { name: "upgrade_plan", arguments: { plan } }, "upgrade_plan", who.token, LINKS);
/** The plan row as it is in Neon, with the moment it was last written. */
const planRow = async (who: TestUser) =>
  (await withOwnerDb((db) => db.query("SELECT plan, status, stripe_subscription_id AS sub, updated_at::text AS written FROM company_plans WHERE org_id = $1", [who.orgId]))).rows[0] as
    | { plan: string; status: string; sub: string; written: string }
    | undefined;
const sessionsOf = async (who: TestUser) => (await withOwnerDb((db) => db.query("SELECT session_id FROM checkout_sessions WHERE org_id = $1", [who.orgId]))).rows.map((r) => r.session_id as string);
/** How often the audit log says that this company's plan changed. */
const planChanges = async (who: TestUser) =>
  (await withOwnerDb((db) => db.query("SELECT action FROM audit_log WHERE org_id = $1 AND action LIKE 'billing:%' ORDER BY id", [who.orgId]))).rows.map((r) => r.action as string);

/** The company's manager asks for the plan in the chat: a real Checkout session, recorded by the server. */
async function checkout(who: TestUser, plan: PaidPlan): Promise<string> {
  const known = await sessionsOf(who);
  const { result } = await upgrade(who, plan);
  expect(result.resultType, JSON.stringify(result)).toBe("input_required");
  return (await sessionsOf(who)).find((id) => !known.includes(id))!;
}
/** ...and pays, and Stripe's webhook says so. */
async function paid(who: TestUser, plan: PaidPlan) {
  const session = await checkout(who, plan);
  const subscription = stripe.pay(session, plan);
  expect((await deliver(checkoutDone(session, subscription.id))).status).toBe(200);
  expect((await planRow(who))?.plan).toBe(plan);
  return { session, subscription };
}
/** The subscription ends at Stripe, and the webhook says so. */
async function cancelled(who: TestUser, subscription: ReturnType<typeof stripe.pay>) {
  subscription.status = "canceled";
  expect((await deliver(stripeEvent("customer.subscription.deleted", subscription))).status).toBe(200);
  expect((await planRow(who))?.plan).toBe("free");
}

describe("billing attacks", { timeout: 300_000 }, () => {
  it("1. staff can't upgrade the company, in the chat or on the plans page", async () => {
    const email = `${crypto.randomUUID()}@example.com`;
    const post = (path: string, body: object, cookie = "") =>
      exports.default.fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie, "CF-Connecting-IP": "203.0.113.77" }, body: JSON.stringify(body) });
    const signUp = await post("/api/auth/sign-up/email", { name: "Mo", email, password: "correct-horse-battery" });
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const userId = ((await signUp.json()) as { user: { id: string } }).user.id;
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)").bind(crypto.randomUUID(), a.orgId, userId, new Date().toISOString()).run();
    expect((await post("/api/auth/organization/set-active", { organizationId: a.orgId }, cookie)).status).toBe(200);
    const member: TestUser = { userId, orgId: a.orgId, token: await accessTokenFor(userId, a.orgId) };

    for (const plan of ["pro", "team"] as const) {
      const { result } = await upgrade(member, plan);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^403 Forbidden/);
      expect((await post("/api/billing/checkout", { plan }, cookie)).status).toBe(403);
    }
    // Refused before anything was made: no call to Stripe, no session, no plan.
    expect(stripe.calls).toEqual([]);
    expect(await sessionsOf(a)).toEqual([]);
    expect(await planRow(a)).toBeUndefined();
    // The same request by the company's manager works, so it was the role that stopped it.
    await checkout(a, "pro");
  });

  it("2. a webhook for company A's Checkout session can't change company B's plan, even when its metadata names B", async () => {
    await paid(b, "pro");
    const before = await planRow(b);
    const session = await checkout(a, "team");
    const subscription = stripe.pay(session, "team");
    const namesB = { metadata: { org_id: b.orgId, orgId: b.orgId, company: b.orgId }, client_reference_id: b.orgId, customer: before!.sub };
    expect((await deliver(checkoutDone(session, subscription.id, namesB))).status).toBe(200);
    expect(await planRow(a)).toMatchObject({ plan: "team", sub: subscription.id });
    expect(await planRow(b)).toEqual(before);

    // A's cancellation, naming B again, takes the plan from A and not from B.
    subscription.status = "canceled";
    expect((await deliver(stripeEvent("customer.subscription.deleted", { ...subscription, ...namesB }))).status).toBe(200);
    expect((await planRow(a))?.plan).toBe("free");
    expect(await planRow(b)).toEqual(before);
  });

  it("3. the same event delivered twice changes the plan once", async () => {
    const session = await checkout(a, "pro");
    const subscription = stripe.pay(session, "pro");
    const event = checkoutDone(session, subscription.id);
    const changes = (await planChanges(a)).length;
    expect(await (await deliver(event)).text()).toBe("Saved");
    const first = await planRow(a);
    expect(first?.plan).toBe("pro");

    // If the second copy were handled, it would now find Team at Stripe and save that.
    subscription.items.data[0].price.product = "learn-mcp-step-21-team";
    const again = await deliver(event);
    expect([again.status, await again.text()]).toEqual([200, "Handled before"]);
    expect(await planRow(a)).toEqual(first); // not even written again
    expect((await planChanges(a)).slice(changes)).toEqual(["billing: free to pro"]);
  });

  it("4. an older event that arrives after a newer one doesn't undo it", async () => {
    const { subscription } = await paid(a, "team");
    const now = Math.floor(Date.now() / 1000);
    // Made an hour ago, when the plan was Team. Really from Stripe, and late.
    const older = stripeEvent("customer.subscription.updated", structuredClone(subscription), { created: now - 3000 });
    await cancelled(a, subscription);
    const changes = await planChanges(a);
    expect((older.data.object as typeof subscription).status).toBe("active");
    expect((await deliver(older)).status).toBe(200);
    expect(await planRow(a)).toMatchObject({ plan: "free", status: "canceled" });
    expect(await planChanges(a)).toEqual(changes);
  });

  it("5. twenty tool calls at once can't go past the limit", async () => {
    const limit = limitOf("free", "toolCalls");
    await setUsage(a.orgId, { toolCalls: limit - 5 });
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool("whoami", {}, a.token)));
    const refused = results.filter((r) => r.result.isError);
    expect(results.length - refused.length).toBe(5);
    for (const r of refused) expect(r.result.content[0].text).toMatch(/^Plan limit reached: your company has used all 100 tool calls/);
    expect((await usageOf(a.orgId)).toolCalls).toBe(limit);
  });

  it("6. a cancellation counts from the very next call", async () => {
    const limit = limitOf("free", "toolCalls");
    const { subscription } = await paid(a, "pro");
    await setUsage(a.orgId, { toolCalls: limit });
    expect((await callTool("whoami", {}, a.token)).result.isError).toBeFalsy(); // more than Free allows, and Pro is paid for
    await cancelled(a, subscription);
    expect((await callTool("whoami", {}, a.token)).result.content[0].text).toMatch(/^Plan limit reached/);
    expect((await usageOf(a.orgId)).toolCalls).toBe(limit + 1);
  });
});
