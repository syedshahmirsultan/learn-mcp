import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";

/**
 * TWO USERS OF ONE COMPANY, over MCP. The database rules keep COMPANIES apart
 * (test/tenancy), and can't help here: Ana and Bo share one org_id, so only
 * the server's own code keeps Ana's work from Bo. Both are plain members.
 *
 * Shared on purpose: the company's sales. Personal: the draft order, the
 * reports and tasks a user started, and the imports a user started.
 */
let ana: TestUser;
let bo: TestUser;
/** Ana's finished report and import, whose texts hold this word. */
const PRIVATE = "Zprivate";
let report: string;
let importId: string;

const EMAIL = "ayesha@khanstationers.pk";
const TEA = "Green Tea (100 bags)";
const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const call = async (who: TestUser, tool: string, args: object = {}) => (await callTool(tool, args, who.token)).result;
const task = (who: TestUser, method: string, taskId: string) =>
  rpc(1, method, method === "tasks/update" ? { taskId, inputResponses: {} } : { taskId }, taskId, who.token, TASKS);

beforeAll(async () => {
  const [admin, ...people] = await Promise.all(["Two users admin", "Ana", "Bo"].map((name) => signUpTestUser(name)));
  await seedDemoInto(admin.orgId);
  [ana, bo] = await Promise.all(
    people.map(async ({ userId }) => {
      await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
        .bind(crypto.randomUUID(), admin.orgId, userId, new Date().toISOString())
        .run();
      return { userId, orgId: admin.orgId, token: await accessTokenFor(userId, admin.orgId) };
    }),
  );
  const saved = {
    year: 2025, through_year: 2025, orders: 1, units: 7, revenue: 6993, pages: 1, products_sold: 1, customers_buying: 1,
    months: [{ month: "2025-12", orders: 1, units: 7, revenue: 6993 }],
    top_products: [{ product: PRIVATE, category: "Test", units: 7, revenue: 6993 }],
    top_customers: [],
  };
  await withOwnerDb(async (db) => {
    report = (
      await db.query(
        `INSERT INTO sales_reports (org_id, report_id, started_by, year, status, report)
         VALUES ($1, gen_random_uuid(), $2, 2025, 'awaiting_approval', $3) RETURNING report_id`,
        [ana.orgId, ana.userId, JSON.stringify(saved)],
      )
    ).rows[0].report_id;
    importId = (
      await db.query("INSERT INTO imports (org_id, created_by, file_hash, total_rows, status) VALUES ($1, $2, $3, 1, 'queued') RETURNING import_id", [
        ana.orgId,
        ana.userId,
        "a".repeat(64),
      ])
    ).rows[0].import_id;
    await db.query("INSERT INTO import_rows (org_id, import_id, row_number, reason) VALUES ($1, $2, 2, $3)", [ana.orgId, importId, PRIVATE]);
  });
}, 600_000);

describe("two users of one company", () => {
  it("share the company's sales (so the checks below aren't passing because Bo sees nothing)", async () => {
    const [hers, his] = await Promise.all([ana, bo].map((who) => call(who, "list_orders", { limit: 5 })));
    expect(hers.structuredContent.matching.orders).toBe(119);
    expect(his.structuredContent).toEqual(hers.structuredContent);
  });

  it("each have their own draft: Bo can't see, change, clear or submit Ana's", async () => {
    expect((await call(ana, "add_to_draft", { customerEmail: EMAIL, items: [{ product: TEA, quantity: 3 }] })).isError).toBeFalsy();
    const before = (await call(ana, "view_draft")).structuredContent;
    expect(before).toMatchObject({ has_draft: true, items: [{ product: TEA, quantity: 3 }] });

    expect((await call(bo, "view_draft")).structuredContent.has_draft).toBe(false);
    expect((await callConfirmed("submit_draft", {}, bo.token)).result.isError).toBe(true);
    await call(bo, "add_to_draft", { items: [{ product: TEA, quantity: 50 }] });
    await callConfirmed("clear_draft", {}, bo.token);

    expect((await call(ana, "view_draft")).structuredContent).toEqual(before);
  });

  it("Ana's report looks to Bo like one that doesn't exist, as a tool and as a task", async () => {
    expect(JSON.stringify(await call(ana, "get_report_status", { report_id: report }))).toContain(PRIVATE);
    expect(JSON.stringify((await task(ana, "tasks/get", report)).result)).toContain(PRIVATE);

    const madeUp = crypto.randomUUID();
    const his = await call(bo, "get_report_status", { report_id: report, include_report: true });
    expect(his.isError).toBe(true);
    expect(his).toEqual(await call(bo, "get_report_status", { report_id: madeUp, include_report: true }));
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const { error } = await task(bo, method, report);
      expect(error, method).toBeDefined();
      expect(error, method).toEqual((await task(bo, method, madeUp)).error);
    }
  });

  it("Ana's import looks to Bo like one that doesn't exist", async () => {
    expect(JSON.stringify(await call(ana, "get_import_status", { import_id: importId }))).toContain(PRIVATE);
    const his = await call(bo, "get_import_status", { import_id: importId });
    expect(his.isError).toBe(true);
    expect(his).toEqual(await call(bo, "get_import_status", { import_id: crypto.randomUUID() }));
  });

  it("without an ID, no tool falls back to a colleague's latest", async () => {
    for (const tool of ["get_report_status", "get_import_status", "view_draft", "whoami", "list_my_companies", "get_company_settings", "list_recent_events"]) {
      const text = JSON.stringify(await call(bo, tool));
      for (const hers of [PRIVATE, ana.userId, report, importId]) expect(text, tool).not.toContain(hers);
    }
  });

  it("calling at the same moment, each gets their own answer", async () => {
    const callers = Array.from({ length: 10 }, (_, i) => (i % 2 ? ana : bo));
    const answers = await Promise.all(callers.map((who) => call(who, "whoami")));
    expect(answers.map((r) => r.structuredContent.userId)).toEqual(callers.map((who) => who.userId));
  });
});
