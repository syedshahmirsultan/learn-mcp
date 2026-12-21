import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signUpTestUser, type TestUser } from "../auth";
import { withOwnerDb } from "../owner-db";
import { rpc } from "../rpc";
import { seedDemoInto } from "../sales";

// Tenant isolation for tasks, with a LIVE run on the other side: knowing
// another company's task ID gives no way to read, answer or stop its report.
// And what tasks/cancel does to the run of one's own.

const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };

describe("tasks and their Workflow runs", { timeout: 300_000 }, () => {
  let mine: TestUser;
  let theirs: TestUser;
  beforeAll(async () => {
    [mine, theirs] = await Promise.all([signUpTestUser("Tasks A"), signUpTestUser("Tasks B")]);
    await Promise.all([seedDemoInto(mine.orgId), seedDemoInto(theirs.orgId)]);
  }, 180_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  const task = (who: TestUser, method: string, taskId: string) =>
    rpc(1, method, method === "tasks/update" ? { taskId, inputResponses: { "confirm-size": { action: "decline" } } } : { taskId }, taskId, who.token, TASKS);
  const runStatus = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;
  const rowOf = async (id: string) => (await withOwnerDb((db) => db.query("SELECT * FROM sales_reports WHERE report_id = $1", [id]))).rows[0];

  /**
   * Starts a 2025 report whose first page keeps failing for a while. Retries
   * wait 10 seconds and more, so the run is caught in the middle of reading.
   */
  async function midRun(who: TestUser, workflow: Awaited<ReturnType<typeof introspectWorkflow>>, failures: number) {
    await workflow.modifyAll(async (m) => m.mockStepError({ name: "read-page-1" }, new Error("Neon is unreachable"), failures));
    const { result } = await rpc(1, "tools/call", { name: "generate_sales_report", arguments: { year: 2025 } }, "generate_sales_report", who.token, TASKS);
    const [run] = await workflow.get();
    await run.waitForStepResult({ name: "plan-pages" });
    return { taskId: result.taskId as string, run };
  }

  it("refuses another company's task ID for get, update and cancel, and its run carries on", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await midRun(theirs, workflow, 1);

    const madeUp = await task(mine, "tasks/get", crypto.randomUUID());
    for (const method of ["tasks/get", "tasks/update", "tasks/cancel"]) {
      const refused = await task(mine, method, taskId);
      expect(refused.result, method).toBeUndefined();
      // Word for word the answer for an ID that doesn't exist.
      expect(refused.error, method).toEqual(madeUp.error);
      expect(refused.error, method).toEqual({ code: -32602, message: "Task not found" });
    }

    // Company B never notices: its run finishes the report.
    await run.waitForStepResult({ name: "save-report" });
    expect((await task(theirs, "tasks/get", taskId)).result.status).toBe("completed");
  });

  it("cancelling a task terminates its Workflow run while it is reading orders", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const { taskId, run } = await midRun(mine, workflow, 3);
    expect((await task(mine, "tasks/get", taskId)).result.status).toBe("working");
    expect(await runStatus(taskId)).not.toBe("terminated");

    expect((await task(mine, "tasks/cancel", taskId)).error).toBeUndefined();
    await run.waitForStatus("terminated");
    expect(await runStatus(taskId)).toBe("terminated");
    expect((await task(mine, "tasks/get", taskId)).result).toMatchObject({ status: "cancelled", statusMessage: "The user cancelled this report." });
    expect(await rowOf(taskId)).toMatchObject({ status: "cancelled", report: null });
  });
});
