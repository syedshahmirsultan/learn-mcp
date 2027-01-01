import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult, introspectWorkflowInstance, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { NOT_COUNTED, resetsOn } from "../src/billing/usage";
import { companyUsage, userState } from "../src/state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { limitOf, setPlan, setUsage, usageOf } from "./plans";
import { callConfirmed, callTool, everyTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";
import { checkoutDone, deliver, fakeStripe } from "./stripe";

// What each plan allows (src/billing/usage.ts), how it is counted
// (src/state/company-usage.ts), and upgrading from the chat.

const FORMS = { elicitation: { form: {} } };
const LINKS = { elicitation: { form: {}, url: {} } };
const PLANS_URL = "http://localhost:8787/plans";
const textOf = (res: any): string => res.result.content[0].text;
const HEADER = "order_date,customer_email,product,quantity";
const csv = (rows: number, quantity = 1) => [HEADER, ...Array.from({ length: rows }, () => `2025-11-03,ayesha@khanstationers.pk,Green Tea (100 bags),${quantity}`)].join("\n");

const call = (who: TestUser, tool: string, args: object, capabilities: object, more: object = {}) => rpc(1, "tools/call", { name: tool, arguments: args, ...more }, tool, who.token, capabilities);
const freshLimits = (who: TestUser) => runInDurableObject(userState(who), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM write_calls"));
const clearUsage = (orgId: string) =>
  runInDurableObject(companyUsage({ orgId }), (_instance, ctx) => {
    ctx.storage.sql.exec("DELETE FROM usage");
    ctx.storage.sql.exec("DELETE FROM taken");
  });
const countOf = (table: "sales_reports" | "imports", orgId: string) =>
  withOwnerDb(async (db) => (await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [orgId])).rows[0].n as number);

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
    expect(await usage.take({ kind: "importedRows", amount: 80, limit: 100 })).toMatchObject({ allowed: true, used: 80 });
    expect(await usage.take({ kind: "importedRows", amount: 30, limit: 100 })).toMatchObject({ allowed: false, used: 80 });
    expect(await usage.take({ kind: "importedRows", amount: 30, limit: 5_000 })).toMatchObject({ allowed: true, used: 110 });
    expect(await usage.read()).toMatchObject({ toolCalls: 0, reportYears: 0, importedRows: 110 });
  });

  it("counts the same work once, and gives it back once", async () => {
    const usage = companyUsage({ orgId: "org_same" });
    const report = { kind: "reportYears", amount: 3, limit: 5, id: "report-1" } as const;
    for (let i = 0; i < 3; i++) expect((await usage.take(report)).allowed).toBe(true);
    expect((await usage.read()).reportYears).toBe(3);
    await usage.giveBack("report-1");
    await usage.giveBack("report-1");
    await usage.giveBack("never-taken");
    expect((await usage.read()).reportYears).toBe(0);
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
  let ana: TestUser; // admin of a company on Free
  let bo: TestUser; // a member of the same company
  beforeAll(async () => {
    ana = await signUpTestUser("Ana (plans)", "free");
    const person = await signUpTestUser("Bo (plans)", "free");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, person.userId, new Date().toISOString())
      .run();
    bo = { userId: person.userId, orgId: ana.orgId, token: await accessTokenFor(person.userId, ana.orgId) };
    await seedDemoInto(ana.orgId);
  }, 300_000);
  beforeEach(async () => {
    await setPlan(ana.orgId, "free");
    await clearUsage(ana.orgId);
    await freshLimits(ana);
    await withOwnerDb((db) => db.query("UPDATE sales_reports SET status = 'failed', error = 'test cleanup' WHERE org_id = $1 AND status IN ('queued', 'running', 'awaiting_confirmation')", [ana.orgId]));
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
    // All members share the plan, and a member is sent to an admin.
    expect(textOf(await callTool("whoami", {}, bo.token))).toContain("An admin of the company can choose");
    expect((await usageOf(ana.orgId)).toolCalls).toBe(FULL);

    // A payment counts from the next call, without a new sign-in.
    await setPlan(ana.orgId, "pro");
    expect((await callTool("whoami", {}, ana.token)).result.isError).toBeFalsy();
  });

  /** Input that every tool accepts, so that only the plan can stop it. */
  const VALID: Record<string, object> = {
    add_policy_document: { document_id: "limits", title: "Limits", text: "1. A rule." },
    add_to_draft: { orderDate: "2026-01-15" },
    answer_business_question: { question: "repeat_customers" },
    approve_report: { report_id: "00000000-0000-4000-8000-000000000000" },
    bulk_import_orders: { csv: csv(1) },
    clear_draft: {},
    compare_designs: { question: "customer_count" },
    create_order: { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 1 }] },
    describe_schema: {},
    find_products: { query: "green tea" },
    generate_sales_report: { year: 2025 },
    get_company_settings: {},
    get_sales_summary: { groupBy: "month" },
    invite_member: { email: "new.person@example.com" },
    list_company_members: {},
    list_my_companies: {},
    list_orders: {},
    list_recent_events: {},
    open_order_form: {},
    search_sales_policy: { question: "What discount may I give?" },
    show_dashboard: { period: "this_year", parts: [{ kind: "kpi", metric: "orders" }] },
    start_sales_report: { year: 2025 },
    submit_draft: {},
    update_company_playbook: { salesTargets: [], productTerms: [], signOffSteps: [] },
    update_company_settings: { currency: "USD" },
    view_draft: {},
    whoami: {},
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
    // Still able to see the plan, upgrade, follow work and remove somebody.
    const free: Record<string, object> = { get_my_plan: {}, upgrade_plan: { plan: "pro" }, get_report_status: {}, get_import_status: {}, remove_member: { email: "nobody@example.com" } };
    expect(Object.keys(free).sort()).toEqual([...NOT_COUNTED].sort());
    for (const [tool, args] of Object.entries(free)) expect(textOf(await callTool(tool, args, ana.token)), tool).not.toContain("Plan limit reached");
    expect((await usageOf(ana.orgId)).toolCalls).toBe(FULL);
  });

  it("counts a call whose tool fails, and not one that never reached it", async () => {
    await callTool("list_orders", { limit: -1 }, ana.token); // refused by the schema
    expect((await usageOf(ana.orgId)).toolCalls).toBe(0);
    expect((await callTool("approve_report", VALID.approve_report, ana.token)).result.isError).toBe(true);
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

  describe("a large share of the plan", () => {
    it("a year's report says in a form how much it uses, then starts, and a second one is refused", async () => {
      const before = await countOf("sales_reports", ana.orgId);
      const asked = (await call(ana, "start_sales_report", { year: 2025 }, FORMS)).result;
      expect(asked.resultType, JSON.stringify(asked)).toBe("input_required");
      const { params } = asked.inputRequests.confirm;
      expect(params.mode).toBe("form");
      expect(params.message).toMatch(/Build the sales report for 2025\.\nThis uses 1 report year, 100% of your company's 1 a month on the Free plan\. 0 will be left until 1 /);
      // Only asked: nothing started, nothing counted.
      expect(await countOf("sales_reports", ana.orgId)).toBe(before);
      expect((await usageOf(ana.orgId)).reportYears).toBe(0);

      const yes = { inputResponses: { confirm: { action: "accept", content: { typed: "report" } } }, requestState: asked.requestState };
      const started = (await call(ana, "start_sales_report", { year: 2025 }, FORMS, yes)).result;
      expect(started.structuredContent, JSON.stringify(started)).toMatchObject({ year: 2025, already_started: false });
      expect((await usageOf(ana.orgId)).reportYears).toBe(1);

      // The same again finds the same report, without a question, and isn't counted again.
      const row = await withOwnerDb(async (db) => (await db.query("UPDATE sales_reports SET status = 'running', report = NULL WHERE report_id = $1 RETURNING report_id", [started.structuredContent.report_id])).rows);
      expect(row).toHaveLength(1);
      expect((await call(ana, "start_sales_report", { year: 2025 }, FORMS)).result.structuredContent).toMatchObject({ already_started: true });
      expect((await usageOf(ana.orgId)).reportYears).toBe(1);

      // Another year doesn't fit any more: refused before any question, and no report is recorded.
      const other = await call(ana, "start_sales_report", { year: 2024 }, FORMS);
      expect(textOf(other)).toMatch(/^Plan limit reached: your company has used all 1 report year of its Free plan/);
      expect(await countOf("sales_reports", ana.orgId)).toBe(before + 1);
    });

    it("doesn't ask when the share is small", async () => {
      await setPlan(ana.orgId, "team");
      expect((await call(ana, "start_sales_report", { year: 2023 }, FORMS)).result.structuredContent).toMatchObject({ already_started: false });
    });

    it("two confirmed at the same moment can't both use the last year", async () => {
      const ask = async (year: number) => (await callTool("start_sales_report", { year }, ana.token)).result.structuredContent.confirmation_token as string;
      const tokens = [await ask(2022), await ask(2021)];
      const before = await countOf("sales_reports", ana.orgId);
      const both = await Promise.all([2022, 2021].map((year, i) => callTool("start_sales_report", { year, confirmation_token: tokens[i] }, ana.token)));
      expect(both.filter((r) => !r.result.isError), JSON.stringify(both)).toHaveLength(1);
      expect(textOf(both.find((r) => r.result.isError))).toMatch(/Plan limit reached|has changed since/);
      expect(await countOf("sales_reports", ana.orgId)).toBe(before + 1);
      expect((await usageOf(ana.orgId)).reportYears).toBe(1);
    });

    it("an import says how many rows it uses, and one that doesn't fit is refused before the question", async () => {
      const before = await countOf("imports", ana.orgId);
      const tooMany = await call(ana, "bulk_import_orders", { csv: csv(101) }, FORMS);
      expect(textOf(tooMany)).toMatch(/^Plan limit reached: this needs 101 imported rows, and your company has 100 of 100 left on its Free plan/);
      expect(await countOf("imports", ana.orgId)).toBe(before);

      const asked = (await call(ana, "bulk_import_orders", { csv: csv(40, 2) }, FORMS)).result;
      expect(asked.inputRequests.confirm.params.message).toContain("This uses 40 imported rows, 40% of your company's 100 a month on the Free plan. 60 will be left");
      expect((await callConfirmed("bulk_import_orders", { csv: csv(40, 2) }, ana.token)).result.structuredContent).toMatchObject({ already_started: false });
      expect((await usageOf(ana.orgId)).importedRows).toBe(40);
      // The same file again changes nothing, here either, even with no rows left.
      await setUsage(ana.orgId, { importedRows: 100 });
      expect((await callConfirmed("bulk_import_orders", { csv: csv(40, 2) }, ana.token)).result.structuredContent).toMatchObject({ already_started: true });
      expect((await usageOf(ana.orgId)).importedRows).toBe(100);
    });
  });

  describe("work that is still running when the plan drops", () => {
    it("a report stops at its next check, before it reads a sale", async () => {
      const reportId = crypto.randomUUID();
      const instance = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
      try {
        await env.SALES_REPORT.create({ id: reportId, params: { tenant: { orgId: ana.orgId, userId: ana.userId, requestId: "req-drop" }, reportId, year: 2025, plan: "pro" } });
        await instance.waitForStatus("complete");
        expect(await instance.getOutput()).toEqual({ reportId, status: "refused", reason: "The company's plan changed from Pro to Free before this report was finished, so it was stopped." });
      } finally {
        await instance.dispose();
      }
    });

    it("an import stops at its next batch, and one on the same or a bigger plan goes on", async () => {
      const importId = await withOwnerDb(
        async (db) =>
          (await db.query("INSERT INTO imports (org_id, created_by, file_hash, total_rows, status) VALUES ($1, $2, $3, 2, 'queued') RETURNING import_id", [ana.orgId, ana.userId, "d".repeat(64)])).rows[0].import_id as string,
      );
      const send = async (plan: "free" | "pro", row: number) => {
        const body = { tenant: { orgId: ana.orgId, userId: ana.userId, requestId: "req-drop" }, importId, plan, rows: [{ row, order_date: "2025-11-03", customer_email: "ayesha@khanstationers.pk", product: "Green Tea (100 bags)", quantity: "1" }] };
        const batch = createMessageBatch("learn-mcp-step-20-order-imports", [{ id: `m${row}`, timestamp: new Date(), attempts: 1, body }]);
        await worker.queue(batch, env);
        expect((await getQueueResult(batch, createExecutionContext())).explicitAcks).toEqual([`m${row}`]);
      };
      const state = () =>
        withOwnerDb(async (db) => (await db.query("SELECT status, refused_reason, (SELECT count(*)::int FROM import_rows r WHERE r.import_id = i.import_id) AS rows FROM imports i WHERE import_id = $1", [importId])).rows[0]);
      await send("free", 2);
      expect(await state()).toEqual({ status: "queued", refused_reason: null, rows: 1 });
      await send("pro", 3);
      // The order that was saved stays.
      expect(await state()).toEqual({ status: "refused", refused_reason: "The company's plan changed from Pro to Free before this import was finished, so it was stopped.", rows: 1 });
    });
  });

  it("get_my_plan shows the plan and what is used, to any member, with no way to pay in it", async () => {
    await setUsage(ana.orgId, { toolCalls: 42, reportYears: 1 });
    const { result } = await callTool("get_my_plan", {}, bo.token);
    expect(result.structuredContent).toMatchObject({
      plan: "free",
      plan_name: "Free",
      usage: [{ kind: "toolCalls", used: 42, limit: 100 }, { kind: "reportYears", used: 1, limit: 1 }, { kind: "importedRows", used: 0, limit: 100 }],
      ends_on: null,
      payment_failed: false,
    });
    expect(result.content[0].text).toMatch(/on the Free plan\.[\s\S]*42 of 100 tool calls\n- 1 of 1 report year\n/);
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
      expect(params).toEqual({ mode: "url", url: expect.stringMatching(/^https:\/\/checkout\.stripe\.com\//), message: expect.stringContaining("$29 a month for your whole company") });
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

    it("is for admins, and the answer is good only for the person, company and plan it was made for", async () => {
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
