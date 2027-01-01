import { env } from "cloudflare:workers";
import { introspectWorkflow, introspectWorkflowInstance } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// start_sales_report and get_report_status, called over MCP: a report started
// for the signed-in user, followed to the end, and seen only by the people
// allowed to see it. The demo data is 119 orders in 2025, revenue 1,127,970.

const YEAR = 2025;

describe("sales report tools", { timeout: 300_000 }, () => {
  let admin: TestUser;
  let colleague: TestUser; // a plain member of admin's company
  let outsider: TestUser; // the admin of another company
  beforeAll(async () => {
    [admin, colleague, outsider] = await Promise.all([signUpTestUser("Report admin"), signUpTestUser("Report colleague"), signUpTestUser("Outsider")]);
    await Promise.all([seedDemoInto(admin.orgId), seedDemoInto(outsider.orgId)]);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), admin.orgId, colleague.userId, Date.now())
      .run();
    // The colleague, signed in to the admin's company.
    colleague = { ...colleague, orgId: admin.orgId, token: await accessTokenFor(colleague.userId, admin.orgId) };
  }, 120_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  const start = async (who: TestUser, year = YEAR) => (await callTool("start_sales_report", { year }, who.token)).result;
  const status = async (who: TestUser, args: object = {}) => (await callTool("get_report_status", args, who.token)).result;

  /** A report row put straight into the database, with no run behind it. */
  async function rowWithoutRun(who: TestUser, state: "queued" | "running"): Promise<string> {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        "INSERT INTO sales_reports (org_id, report_id, started_by, year, status) VALUES ($1, gen_random_uuid(), $2, $3, $4) RETURNING report_id",
        [who.orgId, who.userId, YEAR, state],
      ),
    );
    return rows[0].report_id;
  }
  const clearOpenReports = (who: TestUser) =>
    withOwnerDb((db) => db.query("UPDATE sales_reports SET status = 'failed', error = 'test cleanup' WHERE org_id = $1 AND started_by = $2 AND status IN ('queued', 'running')", [who.orgId, who.userId]));

  it("a member starts a report, gets its ID straight away, and sees the summary once it is built", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => m.disableRetryDelays());

    const started = await start(colleague);
    expect(started.isError).toBeFalsy();
    const { report_id } = started.structuredContent;
    expect(started.structuredContent).toEqual({ report_id, year: YEAR, status: "queued", already_started: false });
    expect(started.content[0].text).toContain("NOT ready yet");

    // The run's ID is the report's ID, and its params are the caller's tenant envelope.
    const [run] = await workflow.get();
    expect(run).toBeDefined();
    // Built, and now waiting (sleeping) for an admin's approval.
    await run.waitForStepResult({ name: "save-report" });

    const done = await status(colleague, { report_id });
    expect(done.isError).toBeFalsy();
    expect(done.structuredContent).toMatchObject({
      report_id,
      year: YEAR,
      status: "awaiting_approval",
      finished: true,
      error: null,
      started_by_you: true,
      current_step: "wait-for-approval",
      published_at: null,
    });
    // The whole report only when asked for, as the TaskStatus widget does. It stays small enough for any host.
    expect(done.structuredContent.report).toBeNull();
    const full = await status(colleague, { report_id, include_report: true });
    expect(full.structuredContent.report).toMatchObject({ year: YEAR, revenue: 1127970, orders: 119 });
    expect(full.structuredContent.report.months).toHaveLength(12);
    expect(full.structuredContent.report.top_products).toHaveLength(10);
    expect(JSON.stringify(full).length).toBeLessThan(20_000);
    expect(done.structuredContent.summary).toMatchObject({
      revenue: 1127970,
      orders: 119,
      top_products: [expect.objectContaining({ product: "Shipping Boxes Medium (25)", revenue: 144000 }), expect.anything(), expect.anything()],
      top_customers: [expect.objectContaining({ customer: "Mariam Javed", revenue: 128640 }), expect.anything(), expect.anything()],
    });
    expect(done.content[0].text).toContain("waiting for a company admin to approve it");

    // No ID: their most recent report.
    expect((await status(colleague)).structuredContent.report_id).toBe(report_id);

    // The colleague is a plain member: they may not approve, not even their own report.
    const notAdmin = (await callConfirmed("approve_report", { report_id }, colleague.token)).result;
    expect(notAdmin.isError).toBe(true);
    expect(notAdmin.content[0].text).toContain("403 Forbidden");
    // Another company's admin can't find it.
    const outsiders = (await callConfirmed("approve_report", { report_id }, outsider.token)).result;
    expect(outsiders.content[0].text).toContain("There is no report with this ID in this company");

    // The company's admin approves it; the run wakes up and publishes it.
    const approved = (await callConfirmed("approve_report", { report_id }, admin.token)).result;
    expect(approved.structuredContent).toEqual({ report_id, status: "approval_sent" });
    await run.waitForStatus("complete");
    expect(await run.getOutput()).toEqual({ reportId: report_id, status: "published" });
    const published = await status(colleague, { report_id });
    expect(published.structuredContent).toMatchObject({ status: "published", finished: true, current_step: "publish" });
    expect(published.structuredContent.published_at).toEqual(expect.any(String));
    expect(published.content[0].text).toContain("approved and published");

    // Approving again sends nothing.
    expect((await callConfirmed("approve_report", { report_id }, admin.token)).result.structuredContent).toEqual({ report_id, status: "already_published" });
  });

  it("won't approve a report that is still being built", async () => {
    await clearOpenReports(admin);
    const reportId = await rowWithoutRun(admin, "running");
    const res = (await callConfirmed("approve_report", { report_id: reportId }, admin.token)).result;
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("still being built");
    await clearOpenReports(admin);
  });

  it("returns the report already in progress instead of starting a second run", async () => {
    await clearOpenReports(admin);
    const reportId = await rowWithoutRun(admin, "running");
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const again = await start(admin);
    expect(again.structuredContent).toEqual({ report_id: reportId, year: YEAR, status: "running", already_started: true });
    expect(await workflow.get()).toEqual([]);
    await clearOpenReports(admin);
  });

  it("gives a report whose run never started a run, under the same ID", async () => {
    await clearOpenReports(admin);
    const reportId = await rowWithoutRun(admin, "queued");
    // Before: the row says queued, but there is no run, so the status says it stopped.
    const before = await status(admin, { report_id: reportId });
    expect(before.structuredContent).toMatchObject({ status: "queued", finished: true });
    expect(before.structuredContent.error).toContain("stopped without finishing");

    await using run = await introspectWorkflowInstance(env.SALES_REPORT, reportId);
    await run.modify(async (m) => m.disableRetryDelays());
    const again = await start(admin);
    expect(again.structuredContent).toMatchObject({ report_id: reportId, already_started: true });
    await run.waitForStepResult({ name: "save-report" });
    expect((await status(admin, { report_id: reportId })).structuredContent).toMatchObject({ status: "awaiting_approval", error: null });
  });

  it("shows a report to its starter and the company's admins only", async () => {
    await clearOpenReports(admin);
    await clearOpenReports(colleague);
    const adminsReport = await rowWithoutRun(admin, "running");
    const colleaguesReport = await rowWithoutRun(colleague, "running");
    const noSuchReport = "There is no report with this ID that the user can see";

    // A plain member can't see an admin's report...
    expect((await status(colleague, { report_id: adminsReport })).content[0].text).toContain(noSuchReport);
    // ...an admin can see a colleague's...
    expect((await status(admin, { report_id: colleaguesReport })).structuredContent).toMatchObject({ report_id: colleaguesReport, started_by_you: false });
    // ...and another company's admin sees neither, with the same answer as for an ID that doesn't exist.
    for (const id of [adminsReport, colleaguesReport, crypto.randomUUID()]) {
      const res = await status(outsider, { report_id: id });
      expect(res.isError).toBe(true);
      expect(res.content[0].text).toContain(noSuchReport);
    }
    // With no ID, an admin gets their OWN most recent report, never a colleague's.
    expect((await status(admin)).structuredContent.report_id).toBe(adminsReport);
    await clearOpenReports(admin);
    await clearOpenReports(colleague);
  });

  it("refuses a year outside 2000 to this year", async () => {
    for (const year of [1999, new Date().getUTCFullYear() + 1]) {
      const res = await start(admin, year);
      expect(res.isError, String(year)).toBe(true);
    }
  });
});
