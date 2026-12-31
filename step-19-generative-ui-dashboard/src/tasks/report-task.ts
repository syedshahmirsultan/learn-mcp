import { ProtocolError, ProtocolErrorCode, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { TOO_MANY_ORDERS, yearsOf } from "../reports/report";
import { runIsDead, sendSizeAnswer, stopRun, type ReportWorkflow } from "../reports/runs";
import { cancelReport, failReport, findOwnReport, isOpen, type ReportRow } from "../reports/store";
import { summarize, summaryLines } from "../reports/summary";
import type { TenantContext } from "../tenant";
import { UNTRUSTED } from "../untrusted";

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
 *   waiting for its starter to confirm the size  input_required, with the question
 *   built (approved or not, see below)           completed, with the report
 *   refused, or too many orders for one report   completed, with isError
 *   a step kept failing, or the run died         failed
 *   cancelled                                    cancelled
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
    | { status: "input_required"; inputRequests: Record<string, object> }
    | { status: "cancelled" }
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
    return { ...fields, status: "completed", statusMessage: `The ${yearsOf(row)} sales report is built.`, result: builtResult(row) };
  }
  if (row.status === "queued" || row.status === "running") {
    return { ...fields, status: "working", statusMessage: progress(row) };
  }
  if (row.status === "awaiting_confirmation") {
    return { ...fields, status: "input_required", statusMessage: "Waiting for the user to confirm the size of the report.", inputRequests: { [SIZE_QUESTION]: sizeQuestion(row) } };
  }
  const reason = row.error ?? "The report was stopped.";
  if (row.status === "cancelled") return { ...fields, status: "cancelled", statusMessage: reason };
  if (row.status === "failed" && !reason.startsWith(TOO_MANY_ORDERS)) {
    return { ...fields, status: "failed", statusMessage: reason, error: { code: ProtocolErrorCode.InternalError, message: reason } };
  }
  return { ...fields, status: "completed", statusMessage: reason, result: { isError: true, content: [{ type: "text", text: reason }] } };
}

// The messages follow the run's steps: start, plan-pages, read-page-N, then
// combine and save-report.
function progress(row: ReportRow): string {
  if (row.status === "queued") return `The ${yearsOf(row)} sales report is starting.`;
  if (row.pages_total === null) return "Counting the orders.";
  if (row.pages_done >= row.pages_total) return `All ${row.pages_total} pages of orders read. Adding them up and saving the report.`;
  return `${row.pages_done} of ${row.pages_total} pages of orders read.`;
}

/**
 * The one question a task can ask, by its key in inputRequests. A key is never
 * used twice in one task, and a report asks at most once, so it can be fixed.
 */
export const SIZE_QUESTION = "confirm-size";

/** A form (elicitation) that states the size and asks for a yes. */
function sizeQuestion(row: ReportRow): object {
  const years = (row.through_year ?? row.year) - row.year + 1;
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `This sales report covers ${years} years, ${yearsOf(row)}: ${(row.orders_total ?? 0).toLocaleString("en-US")} orders. A report this size can take several minutes. Do you want to build it?`,
      requestedSchema: {
        type: "object",
        properties: {
          confirm: { type: "boolean", title: "Build this report", description: "Yes builds the report. No cancels it.", default: false },
        },
        required: ["confirm"],
      },
    },
  };
}

// The client's answer to a form. It comes from outside: check it.
const FormAnswer = z.union([
  z.object({ action: z.literal("accept"), content: z.object({ confirm: z.boolean() }) }),
  z.object({ action: z.enum(["decline", "cancel"]) }),
]);

/** What generate_sales_report would have returned if the client had waited for it. */
function builtResult(row: ReportRow): CallToolResult {
  const report = row.report!;
  const text = [
    `Sales report ${row.report_id} for ${yearsOf(row)} is built. A company admin has to approve it with approve_report before it is published; get_report_status shows whether that has happened. Show the user this summary before anyone approves it.`,
    ...summaryLines(summarize(report)),
  ].join("\n");
  return { content: [{ type: "text", text }], structuredContent: { untrusted_text: UNTRUSTED, report_id: row.report_id, report } };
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
  if (!isOpen(row) || !(await runIsDead(workflow, row.report_id))) return taskFor(row);

  // The run has ended. It may have finished normally between our two reads, so
  // read the row again before calling it dead. If it really is, SAVE that: an
  // ended task must give the same answer every time.
  const latest = await forTenant(ctx, async (db) => {
    const now = await findOwnReport(db, ctx.orgId, ctx.userId, taskId);
    if (!now || !isOpen(now)) return now;
    await failReport(db, ctx.orgId, taskId, "The report's background run stopped without finishing it. Start a new report to try again.");
    return findOwnReport(db, ctx.orgId, ctx.userId, taskId);
  });
  if (!latest) throw notFound();
  return taskFor(latest);
}

/**
 * tasks/cancel: marks the caller's report cancelled, then terminates its run.
 *
 * The row comes first. From then on no step can change the report, so it can't
 * finish behind the user's back even if the run lives a moment longer. A
 * report that is already built stays built, and its run is left alone: it is
 * waiting for an admin's approval, which isn't part of this task.
 */
export async function cancelReportTask(ctx: TenantContext, workflow: ReportWorkflow, taskId: string): Promise<void> {
  const row = await ownReport(ctx, taskId);
  // Already cancelled: try the run once more, in case it couldn't be stopped last time.
  if (row.status !== "cancelled") {
    const cancelled = await forTenant(ctx, (db) => cancelReport(db, ctx.orgId, taskId, "The user cancelled this report."));
    if (!cancelled) return;
  }
  await stopRun(workflow, taskId);
}

/**
 * tasks/update: passes the starter's answer about the size on to the waiting
 * run. ownReport has checked that the caller is the person who started the
 * report, in the same company, and src/index.ts that they are a member right
 * now. The run checks all of it once more when it wakes up.
 *
 * Anything other than a clear yes means no: declining, closing the form, or
 * sending it with "no". Answers to questions that aren't open are ignored, as
 * the extension asks.
 */
export async function answerReportTask(
  ctx: TenantContext,
  workflow: ReportWorkflow,
  taskId: string,
  answers: Record<string, unknown> | undefined,
): Promise<void> {
  const row = await ownReport(ctx, taskId);
  const answer = answers?.[SIZE_QUESTION];
  if (row.status !== "awaiting_confirmation" || answer === undefined) return;
  const parsed = FormAnswer.safeParse(answer);
  if (!parsed.success) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `The answer to "${SIZE_QUESTION}" must have an action, and when that is "accept", content with confirm set to true or false.`,
    );
  }
  const confirmed = parsed.data.action === "accept" && parsed.data.content.confirm;
  await sendSizeAnswer(workflow, taskId, { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId, confirmed });
}
