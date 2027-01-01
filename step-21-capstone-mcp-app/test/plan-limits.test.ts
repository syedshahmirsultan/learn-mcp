import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PLANS } from "../src/billing/plans";
import { NOT_COUNTED, resetsOn } from "../src/billing/usage";
import { companyUsage, userState } from "../src/state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { limitOf, setPlan, setUsage, usageOf } from "./plans";
import { callTool, everyTool, rpc } from "./rpc";
import { checkoutDone, deliver, fakeStripe } from "./stripe";

// What each plan allows (src/billing/usage.ts), how it is counted
// (src/state/company-usage.ts), and upgrading from the chat.

const FORMS = { elicitation: { form: {} } };
const LINKS = { elicitation: { form: {}, url: {} } };
const PLANS_URL = "http://localhost:8787/plans";
const textOf = (res: any): string => res.result.content[0].text;

const call = (who: TestUser, tool: string, args: object, capabilities: object, more: object = {}) => rpc(1, "tools/call", { name: tool, arguments: args, ...more }, tool, who.token, capabilities);
const freshLimits = (who: TestUser) => runInDurableObject(userState(who), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));
const clearUsage = (orgId: string) =>
  runInDurableObject(companyUsage({ orgId }), (_instance, ctx) => {
    ctx.storage.sql.exec("DELETE FROM usage");
  });

describe("CompanyUsage", () => {
  const one = { kind: "toolCalls", amount: 1, limit: 10 } as const;

  it("twenty at the same moment: exactly the limit gets through", async () => {
    const usage = companyUsage({ orgId: "org_together" });
    const results = await Promise.all(Array.from({ length: 20 }, () => usage.take(one)));
    expect(results.filter((r) => r.allowed)).toHaveLength(10);
    expect((await usage.read()).toolCalls).toBe(10);
  });

  it("takes all of an amount or nothing, and an upgrade keeps what was used", async () => {
    const usage = companyUsage({ orgId: "org_amount" });
    expect(await usage.take({ ...one, amount: 80, limit: 100 })).toMatchObject({ allowed: true, used: 80 });
    expect(await usage.take({ ...one, amount: 30, limit: 100 })).toMatchObject({ allowed: false, used: 80 });
    expect(await usage.take({ ...one, amount: 30, limit: 2_000 })).toMatchObject({ allowed: true, used: 110 });
  });

  it("starts from zero in a new month, and each company has its own count", async () => {
    await setUsage("org_month", { toolCalls: 10 }, "2020-01");
    const usage = companyUsage({ orgId: "org_month" });
    expect((await usage.read()).toolCalls).toBe(0);
    expect(await usage.take(one)).toMatchObject({ allowed: true, used: 1 });
    expect((await companyUsage({ orgId: "org_month_2" }).read()).toolCalls).toBe(0);
    expect([resetsOn("2027-01"), resetsOn("2027-12")]).toEqual(["2027-02-01", "2028-01-01"]);
  });
});

describe("over MCP", { timeout: 300_000 }, () => {
  let ana: TestUser; // manager of a company on Free
  let bo: TestUser; // staff of the same company
  beforeAll(async () => {
    ana = await signUpTestUser("Ana (plans)", "free");
    const person = await signUpTestUser("Bo (plans)", "free");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, person.userId, new Date().toISOString())
      .run();
    bo = { userId: person.userId, orgId: ana.orgId, token: await accessTokenFor(person.userId, ana.orgId) };
  }, 300_000);
  beforeEach(async () => {
    await setPlan(ana.orgId, "free");
    await clearUsage(ana.orgId);
    await freshLimits(ana);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const FULL = limitOf("free", "toolCalls");

  it("the last call gets through, and the next says what happened, until when, and where to upgrade", async () => {
    await setUsage(ana.orgId, { toolCalls: FULL - 1 });
    expect((await callTool("whoami", {}, ana.token)).result.isError).toBeFalsy();

    const refused = await callTool("whoami", {}, ana.token);
    expect(refused.result.isError).toBe(true);
    expect(textOf(refused)).toMatch(/^Plan limit reached: your company has used all 100 tool calls of its Free plan for [A-Z][a-z]+\. Nothing was done/);
    expect(textOf(refused)).toMatch(/resets on 1 [A-Z][a-z]+ 20\d\d \(UTC\)\. The user can choose a bigger plan at /);
    expect(textOf(refused)).toContain(PLANS_URL);
    // Everyone shares the plan, and staff are sent to a manager.
    expect(textOf(await callTool("whoami", {}, bo.token))).toContain("A manager of the company can choose");
    expect((await usageOf(ana.orgId)).toolCalls).toBe(FULL);

    // A payment counts from the next call, without a new sign-in.
    await setPlan(ana.orgId, "pro");
    expect((await callTool("whoami", {}, ana.token)).result.isError).toBeFalsy();
  });

  /** Input that every tool accepts, so that only the plan can stop it. */
  const VALID: Record<string, object> = {
    get_company_settings: {},
    invite_member: { email: "new.person@example.com" },
    list_company_members: {},
    update_company_settings: { currency: "USD" },
    whoami: {},
    show_stock: {},
    show_dashboard: {},
    open_reorder_form: {},
    list_stock_movements: { product_id: 1 },
    list_suppliers: {},
    list_purchase_orders: {},
    show_purchase_order: { order_number: "PO-1001" },
    record_stock_movement: { product_id: 1, kind: "received", quantity: 1 },
    record_stock_counts: { counts: [{ product_id: 1, counted: 1 }] },
    save_draft_order: { supplier_id: 1, lines: [{ product_id: 1, quantity: 1 }] },
    receive_delivery: { order_number: "PO-1001" },
    place_purchase_order: { order_number: "PO-1001" },
    cancel_purchase_order: { order_number: "PO-1001" },
    save_products: { products: [{ name: "Limited", unit: "piece" }] },
    save_supplier: { name: "Limited" },
  };

  it("stops EVERY tool except the ones that never count", async () => {
    await setUsage(ana.orgId, { toolCalls: FULL });
    const names = (await everyTool(ana.token)).tools.map((t) => t.name as string);
    // A new tool fails here until it is in one list or the other.
    expect(names.sort()).toEqual([...Object.keys(VALID), ...NOT_COUNTED].sort());
    for (const [tool, args] of Object.entries(VALID)) {
      await freshLimits(ana);
      expect(textOf(await callTool(tool, args, ana.token)), tool).toMatch(/^Plan limit reached: your company has used all 100 tool calls/);
    }
    // Still able to see the plan, upgrade and remove somebody.
    const free: Record<string, object> = { get_my_plan: {}, upgrade_plan: { plan: "pro" }, remove_member: { email: "nobody@example.com" } };
    expect(Object.keys(free).sort()).toEqual([...NOT_COUNTED].sort());
    for (const [tool, args] of Object.entries(free)) expect(textOf(await callTool(tool, args, ana.token)), tool).not.toContain("Plan limit reached");
    expect((await usageOf(ana.orgId)).toolCalls).toBe(FULL);
  });

  it("counts a call whose tool fails, and not one that never reached it", async () => {
    await callTool("update_company_settings", { currency: "ZZZ" }, ana.token); // refused by the schema
    expect((await usageOf(ana.orgId)).toolCalls).toBe(0);
    expect((await callTool("update_company_settings", {}, ana.token)).result.isError).toBe(true);
    expect((await usageOf(ana.orgId)).toolCalls).toBe(1);
  });

  it("refuses when the count can't be made", async () => {
    await runInDurableObject(companyUsage(ana), (_instance, ctx) => void ctx.storage.sql.exec("ALTER TABLE usage RENAME TO away"));
    try {
      const { result } = await callTool("whoami", {}, ana.token);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("the company's plan couldn't be checked. Nothing was done");
    } finally {
      await runInDurableObject(companyUsage(ana), (_instance, ctx) => void ctx.storage.sql.exec("ALTER TABLE away RENAME TO usage"));
    }
  });

  it("get_my_plan shows the plan and what is used, to any member, with no way to pay in it", async () => {
    await setUsage(ana.orgId, { toolCalls: 42 });
    const { result } = await callTool("get_my_plan", {}, bo.token);
    expect(result.structuredContent).toMatchObject({
      plan: "free",
      plan_name: "Free",
      usage: [{ kind: "toolCalls", used: 42, limit: 100 }],
      ends_on: null,
      payment_failed: false,
    });
    expect(result.content[0].text).toMatch(/on the Free plan\.[\s\S]*42 of 100 tool calls\n/);
    expect(JSON.stringify(result)).not.toMatch(/https?:|\$/);
  });

  describe("upgrade_plan", () => {
    let stripe: ReturnType<typeof fakeStripe>;
    beforeEach(() => void (stripe = fakeStripe()));
    const upgrade = (who: TestUser, capabilities: object, more: object = {}, plan = "pro") => call(who, "upgrade_plan", { plan }, capabilities, more);
    const answer = (action: string, requestState: string) => ({ inputResponses: { "open-page": { action } }, requestState });
    const planNow = async () => (await callTool("get_my_plan", {}, ana.token)).result.structuredContent.plan;

    it("opens Stripe's page, never a form, and only the webhook changes the plan", async () => {
      const asked = (await upgrade(ana, LINKS)).result;
      expect(asked.resultType, JSON.stringify(asked)).toBe("input_required");
      expect(Object.keys(asked.inputRequests)).toEqual(["open-page"]);
      const { params } = asked.inputRequests["open-page"];
      expect(params).toEqual({ mode: "url", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), message: expect.stringContaining(`$${PLANS.pro.usd} a month for your whole company`) });
      const [sessionId] = [...stripe.sessions.keys()];
      expect(params.url).toContain(sessionId);

      // "I opened it" is not a payment.
      const opened = (await upgrade(ana, LINKS, answer("accept", asked.requestState))).result;
      expect(opened.structuredContent).toEqual({ status: "waiting_for_payment", current_plan: "free", link: null });
      expect(stripe.sessions.size).toBe(1);
      expect(await planNow()).toBe("free");

      const subscription = stripe.pay(sessionId, "pro");
      expect(await planNow()).toBe("free");
      expect((await deliver(checkoutDone(sessionId, subscription.id))).status).toBe(200);
      expect(await planNow()).toBe("pro");
      expect((await upgrade(ana, LINKS, answer("accept", asked.requestState))).result.structuredContent).toMatchObject({ status: "changed", current_plan: "pro" });
    });

    it("gives a plain link to an app that can't open one, and makes no payment page for it", async () => {
      for (const capabilities of [{}, FORMS, { elicitation: {} }]) {
        const { result } = await upgrade(ana, capabilities);
        expect(result.structuredContent).toEqual({ status: "open_link", current_plan: "free", link: PLANS_URL });
      }
      expect(stripe.calls).toEqual([]);
    });

    it("is for managers, and the answer is good only for the person, company and plan it was made for", async () => {
      expect(textOf(await upgrade(bo, LINKS))).toMatch(/^403 Forbidden/);
      const { requestState } = (await upgrade(ana, LINKS)).result;
      const other = await signUpTestUser("Other (plans)", "free");
      for (const res of [await upgrade(other, LINKS, answer("accept", requestState)), await upgrade(ana, LINKS, answer("accept", requestState), "team"), await upgrade(ana, LINKS, answer("accept", "made-up"))]) {
        expect(textOf(res)).toContain("upgrade_plan did nothing");
      }
      expect(textOf(await upgrade(ana, LINKS, answer("decline", requestState)))).toContain("did not open the page");
    });

    it("says so when Stripe can't be reached, or when there is a paid plan already", async () => {
      stripe.down = true;
      expect(textOf(await upgrade(ana, LINKS))).toContain("could not make the payment page just now. Nothing was paid");
      stripe.down = false;
      await setPlan(ana.orgId, "pro");
      expect(textOf(await upgrade(ana, LINKS, {}, "team"))).toMatch(/already has the Pro plan[\s\S]*\/plans/);
      expect(stripe.sessions.size).toBe(0);
    });
  });
});
