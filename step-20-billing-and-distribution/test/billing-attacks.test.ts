import { env, exports } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult, introspectWorkflowInstance } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { PaidPlan } from "../src/billing/plans";
import type { OrderImportMessage } from "../src/imports/queue";
import { APPROVAL_EVENT, type ReportParams } from "../src/reports/report";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { limitOf, setUsage, usageOf } from "./plans";
import { callConfirmed, callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";
import { checkoutDone, deliver, fakeStripe, stripeEvent } from "./stripe";

/**
 * THE BILLING ATTACKS: step 20 isn't done until all of these pass. Each goes in
 * where an attacker or bad luck would: the /mcp endpoint, the signed webhook,
 * the plans page, the queue consumer and the Workflow. Only Stripe is pretended
 * (test/stripe.ts). The smaller tests are in billing-webhook, billing-checkout
 * and plan-limits.
 */
const BASE = "http://localhost:8787";
const LINKS = { elicitation: { form: {}, url: {} } };
let a: TestUser; // the admin of company A
let b: TestUser; // the admin of company B
let stripe: ReturnType<typeof fakeStripe>;

beforeAll(async () => {
  [a, b] = await Promise.all([signUpTestUser("Company A", "free"), signUpTestUser("Company B", "free")]);
  await seedDemoInto(a.orgId);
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

/** The company's admin asks for the plan in the chat: a real Checkout session, recorded by the server. */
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
  it("1. a member who isn't an admin can't upgrade the company, in the chat or on the plans page", async () => {
    const email = `${crypto.randomUUID()}@example.com`;
    const post = (path: string, body: object, cookie = "") =>
      exports.default.fetch(BASE + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie, "CF-Connecting-IP": "203.0.113.77" }, body: JSON.stringify(body) });
    const signUp = await post("/api/auth/sign-up/email", { name: "Mo", email, password: "correct-horse-battery" });
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const userId = ((await signUp.json()) as { user: { id: string } }).user.id;
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)").bind(crypto.randomUUID(), a.orgId, userId, new Date().toISOString()).run();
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
    // The same request by the company's admin works, so it was the role that stopped it.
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
    subscription.items.data[0].price.product = "learn-mcp-step-20-team";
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

  describe("6. a cancellation stops work that hasn't finished", () => {
    beforeEach(() => setUsage(a.orgId, { toolCalls: 0, reportYears: 0, importedRows: 0 }));
    const reportRow = (id: string) => withOwnerDb(async (db) => (await db.query("SELECT status, error, pages_done, report, published_at FROM sales_reports WHERE report_id = $1", [id])).rows[0]);
    const WHY = (what: string) => `The company's plan changed from Pro to Free before this ${what} was finished, so it was stopped.`;

    it("a queued report stops at its first check, and never reads a sale", async () => {
      const { subscription } = await paid(a, "pro");
      // Holds the run back, as a busy Cloudflare would: the report stays queued.
      let held: { id?: string; params?: ReportParams } | undefined;
      const create = vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (options) => {
        held = options as typeof held;
        return {} as WorkflowInstance;
      });
      const { result } = await callConfirmed("start_sales_report", { year: 2025 }, a.token);
      const reportId = result.structuredContent?.report_id as string;
      expect(reportId, JSON.stringify(result)).toBeTruthy();
      create.mockRestore();
      expect((await reportRow(reportId)).status).toBe("queued");

      await cancelled(a, subscription);
      const run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      try {
        await env.SALES_REPORT.create(held as WorkflowInstanceCreateOptions<ReportParams>);
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toEqual({ reportId, status: "refused", reason: WHY("report") });
      } finally {
        await run.dispose();
      }
      expect(await reportRow(reportId)).toMatchObject({ status: "refused", error: WHY("report"), pages_done: 0, report: null, published_at: null });
    });

    it("a built report that waits for approval isn't published, even when an admin approves it", async () => {
      const { subscription } = await paid(a, "pro");
      const reportId = crypto.randomUUID();
      const run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      try {
        await env.SALES_REPORT.create({ id: reportId, params: { tenant: { orgId: a.orgId, userId: a.userId, requestId: "req-wait" }, reportId, year: 2025, plan: "pro" } });
        await run.waitForStepResult({ name: "save-report" });
        await cancelled(a, subscription);
        await (await env.SALES_REPORT.get(reportId)).sendEvent({ type: APPROVAL_EVENT, payload: { approverUserId: a.userId, requestId: "req-approve" } });
        await run.waitForStatus("complete");
        expect(await run.getOutput()).toMatchObject({ reportId, status: "refused" });
      } finally {
        await run.dispose();
      }
      expect(await reportRow(reportId)).toMatchObject({ status: "refused", error: WHY("report"), published_at: null });
    });

    it("an import stops at its next message: what was saved stays, and nothing more is saved", async () => {
      const { subscription } = await paid(a, "pro");
      // Takes the messages the tool sends, to deliver them one by one.
      const messages: OrderImportMessage[] = [];
      vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (batch) => {
        for (const m of batch) messages.push(structuredClone(m.body) as OrderImportMessage);
        return {} as QueueSendBatchResponse;
      });
      const csv = ["order_date,customer_email,product,quantity", ...Array.from({ length: 101 }, () => "2025-11-03,ayesha@khanstationers.pk,Green Tea (100 bags),1")].join("\n");
      const { result } = await callConfirmed("bulk_import_orders", { csv }, a.token);
      const importId = result.structuredContent?.import_id as string;
      expect(importId, JSON.stringify(result)).toBeTruthy();
      expect(messages.length).toBeGreaterThanOrEqual(2);

      const orders = () => withOwnerDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [a.orgId])).rows[0].n as number);
      const handle = async (body: OrderImportMessage) => {
        const batch = createMessageBatch("learn-mcp-step-20-order-imports", [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body }]);
        await worker.queue(batch, env);
        expect((await getQueueResult(batch, createExecutionContext())).explicitAcks).toHaveLength(1); // handled, so never sent again
      };
      const before = await orders();
      await handle(messages[0]);
      const saved = await orders();
      expect(saved).toBe(before + messages[0].rows.length);

      await cancelled(a, subscription);
      for (const m of messages.slice(1)) await handle(m);
      expect(await orders()).toBe(saved);
      const row = await withOwnerDb(async (db) => (await db.query("SELECT status, refused_reason FROM imports WHERE import_id = $1", [importId])).rows[0]);
      expect(row).toEqual({ status: "refused", refused_reason: WHY("import") });
    });
  });
});
