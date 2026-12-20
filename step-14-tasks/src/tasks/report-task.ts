import { ProtocolError, ProtocolErrorCode, type CallToolResult } from "@modelcontextprotocol/server";
import { forTenant } from "../db/tenant";
import { TOO_MANY_ORDERS } from "../reports/report";
import { runIsDead, type ReportWorkflow } from "../reports/runs";
import { failReport, findOwnReport, type ReportRow } from "../reports/store";
import { summarize, summaryLines } from "../reports/summary";
import type { TenantContext } from "../tenant";

/**
 * A sales report seen as an MCP task (the Tasks extension,
 * io.modelcontextprotocol/tasks, 2026-07-28).
 *
 * ONE ID for three things: the task, the report (its row in Neon) and the
 * Workflow instance that builds it. So any copy of this stateless Worker can
 * answer for any task, and nothing has to be remembered between requests.
 *
 * WHERE THE STATUS COMES FROM: the report's row, which the run updates as it
 * goes. Cloudflare keeps a finished instance for only a few days, so it can't
 * be the record. The live instance is asked only while the row says the report
 * is still being built, to catch a run that died without recording why.
 *
 *   the report                                   the task
 *   queued, running                              working
 *   built (approved or not, see below)           completed, with the report
 *   refused, or too many orders for one report   completed, with isError
 *   a step kept failing, or the run died         failed
 *
 * "failed" is only for work that BROKE. When the job ran and its answer is
 * no, the extension wants "completed" with an error result, as for any tool.
 *
 * THE TASK ENDS WHEN THE REPORT IS BUILT, not when an admin approves it. The
 * approval may take days and comes from someone else, through approve_report.
 * An ended task must never change again, so its result doesn't say whether the
 * report has been approved: get_report_status does.
 */

/** How often clients are asked to check. A report usually takes under a minute. */
const POLL_INTERVAL_MS = 5_000;

// Types, not interfaces: the SDK wants results it can index by any key.
type TaskFields = {
  taskId: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  /** null: no expiry. The report's row is never deleted, so a task can always be looked up. */
  ttlMs: null;
  pollIntervalMs: number;
};

export type ReportTask = TaskFields &
  (
    | { status: "working" }
    | { status: "completed"; result: CallToolResult }
    | { status: "failed"; error: { code: number; message: string } }
  );

/** The task for a report's row, as it is now. Reads nothing. */
export function taskFor(row: ReportRow): ReportTask {
  const fields: TaskFields = {
    taskId: row.report_id,
    createdAt: new Date(row.created_at).toISOString(),
    lastUpdatedAt: new Date(row.updated_at).toISOString(),
    ttlMs: null,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
  // Built. Checked first: whatever happens to the approval later, this task
  // has ended and keeps its result.
  if (row.report) {
    return { ...fields, status: "completed", statusMessage: `The ${row.year} sales report is built.`, result: builtResult(row) };
  }
  if (row.status === "queued" || row.status === "running") {
    return { ...fields, status: "working", statusMessage: progress(row) };
  }
  const reason = row.error ?? "The report was stopped.";
  if (row.status === "failed" && !reason.startsWith(TOO_MANY_ORDERS)) {
    return { ...fields, status: "failed", statusMessage: reason, error: { code: ProtocolErrorCode.InternalError, message: reason } };
  }
  return { ...fields, status: "completed", statusMessage: reason, result: { isError: true, content: [{ type: "text", text: reason }] } };
}

function progress(row: ReportRow): string {
  if (row.status === "queued") return `The ${row.year} sales report is starting.`;
  if (row.pages_total === null) return "Counting the year's orders.";
  return `${row.pages_done} of ${row.pages_total} pages of orders read.`;
}

/** What generate_sales_report would have returned if the client had waited for it. */
function builtResult(row: ReportRow): CallToolResult {
  const report = row.report!;
  const text = [
    `Sales report ${row.report_id} for ${row.year} is built. A company admin has to approve it with approve_report before it is published; get_report_status shows whether that has happened. Show the user this summary before anyone approves it.`,
    ...summaryLines(summarize(report)),
  ].join("\n");
  return { content: [{ type: "text", text }], structuredContent: { report_id: row.report_id, report } };
}

// The same answer for an ID that doesn't exist, isn't an ID at all, or belongs
// to someone else, so a guessed ID says nothing about other people's reports.
const notFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Task not found");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The caller's own task, or a "Task not found" error. Only the person who
 * started a report, in the company they started it in, may use its task.
 * (Admins can see a colleague's report with get_report_status.)
 */
export async function ownReport(ctx: TenantContext, taskId: string): Promise<ReportRow> {
  if (!UUID.test(taskId)) throw notFound();
  const row = await forTenant(ctx, (db) => findOwnReport(db, ctx.orgId, ctx.userId, taskId), { readOnly: true });
  if (!row) throw notFound();
  return row;
}

/** tasks/get: the caller's task, after checking that a report still being built has a live run. */
export async function getReportTask(ctx: TenantContext, workflow: ReportWorkflow, taskId: string): Promise<ReportTask> {
  const row = await ownReport(ctx, taskId);
  const building = row.status === "queued" || row.status === "running";
  if (!building || !(await runIsDead(workflow, row.report_id))) return taskFor(row);

  // The run has ended. It may have finished normally between our two reads, so
  // read the row again before calling it dead. If it really is, SAVE that: an
  // ended task must give the same answer every time.
  const latest = await forTenant(ctx, async (db) => {
    const now = await findOwnReport(db, ctx.orgId, ctx.userId, taskId);
    if (now?.status !== "queued" && now?.status !== "running") return now;
    await failReport(db, ctx.orgId, taskId, "The report's background run stopped without finishing it. Start a new report to try again.");
    return findOwnReport(db, ctx.orgId, ctx.userId, taskId);
  });
  if (!latest) throw notFound();
  return taskFor(latest);
}
