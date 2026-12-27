import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportWorkflow } from "../src/reports/runs";
import { getReportTask } from "../src/tasks/report-task";
import type { TenantContext } from "../src/tenant";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";

// generate_sales_report as an MCP task, called over MCP as a client that
// supports Tasks, and as one that doesn't.

const YEAR = 2025;
const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };

describe("sales report tasks", { timeout: 300_000 }, () => {
  let admin: TestUser;
  let colleague: TestUser; // a plain member of admin's company
  let outsider: TestUser; // the admin of another company
  beforeAll(async () => {
    [admin, colleague, outsider] = await Promise.all([signUpTestUser("Task admin"), signUpTestUser("Task colleague"), signUpTestUser("Task outsider")]);
    await seedDemoInto(admin.orgId);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), admin.orgId, colleague.userId, Date.now())
      .run();
    colleague = { ...colleague, orgId: admin.orgId, token: await accessTokenFor(colleague.userId, admin.orgId) };
  }, 120_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  const generate = (who: TestUser, capabilities: object = TASKS) =>
    rpc(1, "tools/call", { name: "generate_sales_report", arguments: { year: YEAR } }, "generate_sales_report", who.token, capabilities);
  const task = (who: TestUser, taskId: string, method = "tasks/get", capabilities: object = TASKS) =>
    rpc(1, method, method === "tasks/update" ? { taskId, inputResponses: {} } : { taskId }, taskId, who.token, capabilities);

  /** A report row put straight into the database, with no run behind it. */
  async function row(who: TestUser, status: string, error: string | null = null): Promise<string> {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        "INSERT INTO sales_reports (org_id, report_id, started_by, year, status, error) VALUES ($1, gen_random_uuid(), $2, $3, $4, $5) RETURNING report_id",
        [who.orgId, who.userId, YEAR, status, error],
      ),
    );
    return rows[0].report_id;
  }
  const setRow = (id: string, set: string) => withOwnerDb((db) => db.query(`UPDATE sales_reports SET ${set} WHERE report_id = $1`, [id]));

  it("the server says it supports Tasks", async () => {
    const { capabilities } = (await rpc(1, "server/discover", {}, undefined, admin.token)).result;
    expect(capabilities.extensions["io.modelcontextprotocol/tasks"]).toEqual({});
    // The skills extension is still there beside it.
    expect(capabilities.extensions["io.modelcontextprotocol/skills"]).toBeDefined();
  });

  it("returns a task straight away, and the report through tasks/get once it is built", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => m.disableRetryDelays());

    const handle = (await generate(colleague)).result;
    expect(handle).toMatchObject({ resultType: "task", status: "working", taskId: expect.any(String), ttlMs: null, pollIntervalMs: 5000 });
    expect(handle.isError).toBeUndefined();

    // The very first tasks/get finds it (whatever its status is by then).
    const first = (await task(colleague, handle.taskId)).result;
    expect(first).toMatchObject({ resultType: "complete", taskId: handle.taskId, status: expect.stringMatching(/^(working|completed)$/) });

    const [run] = await workflow.get();
    await run.waitForStepResult({ name: "save-report" });
    const done = (await task(colleague, handle.taskId)).result;
    expect(done.status).toBe("completed");
    expect(done.result.isError).toBeUndefined();
    expect(done.result.structuredContent).toMatchObject({ report_id: handle.taskId, report: { year: YEAR, orders: 119, revenue: 1127970 } });
    expect(done.result.structuredContent.report.months).toHaveLength(12);
    expect(done.result.content[0].text).toContain("approve_report");

    // The same ID works in the fallback tools.
    const status = (await callTool("get_report_status", { report_id: handle.taskId }, colleague.token)).result;
    expect(status.structuredContent).toMatchObject({ report_id: handle.taskId, status: "awaiting_approval" });

    // Approving it later doesn't change the ended task's result.
    await callConfirmed("approve_report", { report_id: handle.taskId }, admin.token);
    await run.waitForStatus("complete");
    const later = (await task(colleague, handle.taskId)).result;
    expect(later.status).toBe("completed");
    expect(later.result).toEqual(done.result);
  });

  it("returns the same task for a report already in progress", async () => {
    const id = await row(admin, "running");
    expect((await generate(admin)).result).toMatchObject({ resultType: "task", taskId: id, status: "working" });
    await setRow(id, "status = 'failed', error = 'test cleanup'");
  });

  it("gives a client without Tasks a report ID instead, and refuses its tasks/ calls", async () => {
    const id = await row(admin, "running");
    const plain = (await generate(admin, {})).result;
    expect(plain.resultType).toBe("complete");
    expect(plain.structuredContent).toEqual({ report_id: id, year: YEAR, already_started: true });
    expect(plain.content[0].text).toContain("get_report_status");

    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const { error } = await task(admin, id, method, {});
      expect(error, method).toMatchObject({ code: -32021, data: { requiredCapabilities: TASKS } });
    }
    await setRow(id, "status = 'failed', error = 'test cleanup'");
  });

  it("answers only the person who started it: for anyone else the task doesn't exist", async () => {
    const id = await row(colleague, "failed", "It broke.");
    const unknown = (await task(colleague, crypto.randomUUID())).error;
    expect(unknown).toEqual({ code: -32602, message: "Task not found" });
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      // Another company's admin, and even the admin of this one.
      for (const who of [outsider, admin]) expect((await task(who, id, method)).error, method).toEqual(unknown);
      expect((await task(colleague, "not-an-id", method)).error, method).toEqual(unknown);
    }
    expect((await task(colleague, id)).result.status).toBe("failed");
    for (const method of ["tasks/update", "tasks/cancel"]) expect((await task(colleague, id, method)).result, method).toMatchObject({ resultType: "complete" });
  });

  it("tells a report that broke from one that was refused", async () => {
    const broke = (await task(admin, await row(admin, "failed", 'The report stopped at step "combine" after several tries.'))).result;
    expect(broke).toMatchObject({ status: "failed", error: { code: -32603, message: expect.stringContaining("combine") } });

    for (const [status, error] of [["refused", "No longer a member."], ["failed", "This report would cover more than 100000 orders, more than one report can read."]]) {
      const refused = (await task(admin, await row(admin, status, error))).result;
      expect(refused, error).toMatchObject({ status: "completed", result: { isError: true, content: [{ type: "text", text: error }] } });
    }
  });

  it("shows how many pages have been read", async () => {
    const id = await row(admin, "running");
    await setRow(id, "pages_done = 3, pages_total = 8");
    const alive = { get: async () => ({ status: async () => ({ status: "running" }) }) } as unknown as ReportWorkflow;
    const ctx = { orgId: admin.orgId, userId: admin.userId, placement: { tier: "shared" } } as TenantContext;
    expect(await getReportTask(ctx, alive, id)).toMatchObject({ status: "working", statusMessage: "3 of 8 pages of orders read." });

    // Cloudflare can't be reached: that says nothing about the run, so the task goes on.
    const unreachable = { get: async () => { throw new Error("network connection lost"); } } as unknown as ReportWorkflow;
    expect((await getReportTask(ctx, unreachable, id)).status).toBe("working");

    // No such run any more: the task has failed, and stays failed.
    const gone = { get: async () => { throw new Error("instance.not_found"); } } as unknown as ReportWorkflow;
    expect((await getReportTask(ctx, gone, id)).status).toBe("failed");
    expect((await getReportTask(ctx, alive, id)).status).toBe("failed");
  });
});
