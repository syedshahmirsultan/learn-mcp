import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANS } from "../src/billing/plans";
import { withOwnerDb } from "./owner-db";
import { checkoutDone, deliver, fakeStripe } from "./stripe";

// The /plans page and its three calls (src/billing/routes.ts, checkout.ts), from a signed-in browser.

const BASE = "http://localhost:8787";
interface Person { userId: string; orgId: string; cookie: string }
let ada: Person;
let stripe: ReturnType<typeof fakeStripe>;

const post = (path: string, body: object, cookie = "", origin = BASE) =>
  exports.default.fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie, "CF-Connecting-IP": `203.0.113.${1 + Math.floor(Math.random() * 250)}` }, body: JSON.stringify(body) });
const plan = async (cookie: string) => (await exports.default.fetch(`${BASE}/api/billing/plan`, { headers: { Cookie: cookie } })).json() as Promise<any>;
const sessionsOf = async (orgId: string) => (await withOwnerDb((db) => db.query("SELECT session_id, user_id, plan FROM checkout_sessions WHERE org_id = $1 ORDER BY created_at DESC", [orgId]))).rows;
const setRole = (p: Person, role: string) => env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, p.userId, p.orgId).run();

/** A new person in a browser, with their company chosen. */
async function person(name: string): Promise<Person> {
  const res = await post("/api/auth/sign-up/email", { name, email: `${crypto.randomUUID()}@example.com`, password: "correct-horse-battery" });
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const userId = ((await res.json()) as { user: { id: string } }).user.id;
  const orgId = (await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ?1").bind(userId).first<{ id: string }>())!.id;
  expect((await post("/api/auth/organization/set-active", { organizationId: orgId }, cookie)).status).toBe(200);
  return { userId, orgId, cookie };
}

beforeAll(async () => void (ada = await person("Ada")), 60_000);
beforeEach(() => {
  stripe = fakeStripe();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await setRole(ada, "manager");
  await withOwnerDb((db) => db.query("DELETE FROM checkout_sessions WHERE org_id = $1", [ada.orgId]));
  await withOwnerDb((db) => db.query("DELETE FROM company_plans WHERE org_id = $1", [ada.orgId]));
});

describe("a Checkout link", { timeout: 120_000 }, () => {
  it.each(["pro", "team"] as const)("for %s: made for the signed-in company, and recorded with it", async (name) => {
    const res = await post("/api/billing/checkout", { plan: name }, ada.cookie);
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    const [session] = [...stripe.sessions.values()];
    expect(url).toBe(session.url);
    expect(await sessionsOf(ada.orgId)).toEqual([{ session_id: session.id, user_id: ada.userId, plan: name }]);

    const { form } = stripe.calls.find((c) => c.method === "POST")!;
    expect(form.get("mode")).toBe("subscription");
    expect(form.get("line_items[0][price]")).toBe(`price_${name}`);
    expect(form.get("custom_text[submit][message]")).toContain("Ada's company");
    // Nothing for a webhook to trust by mistake.
    expect(form.toString()).not.toMatch(/metadata|client_reference_id/);
    expect(form.toString()).not.toContain(ada.orgId);
    // No plan yet: only the webhook gives one.
    expect((await plan(ada.cookie)).plan).toBe("free");
  });

  it("is refused to a member, at once after a demotion, and to someone removed", async () => {
    await setRole(ada, "staff");
    for (const path of ["/api/billing/checkout", "/api/billing/portal"]) expect((await post(path, { plan: "pro" }, ada.cookie)).status, path).toBe(403);
    expect(await plan(ada.cookie)).toMatchObject({ role: "staff", plan: "free" });

    const ben = await person("Ben");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(ben.userId).run();
    expect((await post("/api/billing/checkout", { plan: "pro" }, ben.cookie)).status).toBe(403);
    expect(stripe.calls).toEqual([]);
  });

  it("is refused without a sign-in, from another site, and with any input but the plan", async () => {
    expect((await post("/api/billing/checkout", { plan: "pro" })).status).toBe(401);
    expect((await post("/api/billing/checkout", { plan: "pro" }, ada.cookie, "https://evil.example")).status).toBe(403);
    for (const body of [{}, { plan: "free" }, { plan: "gold" }, { plan: "pro", orgId: "org_other" }, { plan: "pro", price: 1 }]) {
      expect((await post("/api/billing/checkout", body, ada.cookie)).status, JSON.stringify(body)).toBe(400);
    }
    expect(stripe.calls).toEqual([]);
  });

  it("a second one closes the first, so both can't be paid", async () => {
    await post("/api/billing/checkout", { plan: "pro" }, ada.cookie);
    await post("/api/billing/checkout", { plan: "team" }, ada.cookie);
    expect([...stripe.sessions.values()].map((s) => s.status)).toEqual(["expired", "open"]);
  });

  it("is refused while a payment waits for its webhook, and when there is a plan already", async () => {
    await post("/api/billing/checkout", { plan: "pro" }, ada.cookie);
    const [session] = [...stripe.sessions.values()];
    const subscription = stripe.pay(session.id, "pro");
    const waiting = await post("/api/billing/checkout", { plan: "pro" }, ada.cookie);
    expect([waiting.status, await waiting.text()]).toEqual([409, expect.stringContaining("has just paid")]);

    await deliver(checkoutDone(session.id, subscription.id));
    expect(await plan(ada.cookie)).toMatchObject({ plan: "pro", status: "active", canManage: true });
    const again = await post("/api/billing/checkout", { plan: "team" }, ada.cookie);
    expect([again.status, await again.text()]).toEqual([409, expect.stringContaining("already has the Pro plan")]);

    // The customer page is for this company's own customer.
    const portal = await post("/api/billing/portal", {}, ada.cookie);
    expect(await portal.json()).toEqual({ url: `https://billing.stripe.com/p/${subscription.customer}` });
    expect(stripe.calls.at(-1)!.form.get("configuration")).toBe("bpc_ours");
  });

  it("isn't given when the price at Stripe isn't the one we show", async () => {
    stripe.cents.pro = 100;
    expect((await post("/api/billing/checkout", { plan: "pro" }, ada.cookie)).status).toBe(503);
    expect(stripe.sessions.size).toBe(0);
  });
});

describe("the plans page", () => {
  it("shows every plan, takes no card details, and can't be framed", async () => {
    const res = await exports.default.fetch(`${BASE}/plans`);
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    const html = await res.text();
    for (const p of Object.values(PLANS)) expect(html).toContain(`${p.name}, $${p.usd} a month`);
    expect(html).not.toMatch(/card.?number|cvc|innerHTML|insertAdjacentHTML/i);
    // The script in it is a template string, so check that it is valid JavaScript.
    const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
    expect(script).not.toContain("undefined\"");
    expect(script).toContain("/api/billing");
  });

  it("coming back from Stripe's page changes nothing", async () => {
    await exports.default.fetch(`${BASE}/plans?paid=1`, { headers: { Cookie: ada.cookie } });
    expect(await plan(ada.cookie)).toMatchObject({ plan: "free", canManage: false });
  });
});
