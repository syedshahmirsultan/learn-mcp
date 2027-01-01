import { inSpan } from "../observe/spans";
import { tenantEnvelope, type TenantContext } from "../tenant/context";
import { APPROVAL_EVENT, type ApprovalEvent, SIZE_ANSWER_EVENT, type ReportParams, type SizeAnswer } from "./report";

/**
 * Starting and looking up generate_sales_report runs (Workflow instances).
 * The tools get the Workflow binding passed in (src/server.ts), the way
 * bulk_import_orders gets its queue, so no tool reads the Worker's env.
 */

/** What the tools need from the SALES_REPORT binding. */
export type ReportWorkflow = Pick<Workflow<ReportParams>, "create" | "get">;

const about = (reportId: string) => ({ "app.report_id": reportId });

const readStatus = (workflow: ReportWorkflow, reportId: string): Promise<InstanceStatus["status"]> =>
  inSpan("workflow status", about(reportId), async () => (await (await workflow.get(reportId)).status()).status);

const sendEvent = (workflow: ReportWorkflow, reportId: string, event: { type: string; payload: unknown }): Promise<void> =>
  inSpan("workflow send event", { ...about(reportId), "app.event": event.type }, async () => (await workflow.get(reportId)).sendEvent(event));

/**
 * Starts the run for a report. The instance ID IS the report ID, so a report
 * has at most one run: if the instance already exists (an earlier call
 * created it and then lost its answer), that run is the one, and this is not
 * an error.
 *
 * The params are the step 7 tenant envelope, from the verified token of THIS
 * call, never from tool input, plus the company's plan now and the report's ID and years.
 */
export async function startRun(workflow: ReportWorkflow, ctx: TenantContext, reportId: string, year: number, throughYear = year): Promise<void> {
  try {
    const labels = { ...about(reportId), "app.request_id": ctx.requestId, "app.org_id": ctx.orgId };
    await inSpan("workflow create", labels, () => workflow.create({ id: reportId, params: { tenant: tenantEnvelope(ctx), reportId, year, throughYear, plan: ctx.plan } }));
  } catch (err) {
    if (err instanceof Error && err.message.includes("instance.already_exists")) return;
    throw err;
  }
}

/**
 * The run's live status from Cloudflare, or "unknown" when there is no such
 * instance any more: a finished instance is kept only a few days (3 on the
 * free plan), so the report's row in Neon is the lasting record.
 */
export async function runStatus(workflow: ReportWorkflow, reportId: string): Promise<InstanceStatus["status"]> {
  try {
    return await readStatus(workflow, reportId);
  } catch {
    return "unknown";
  }
}

/**
 * Has the run ended, or is there none? Unlike runStatus, a failed lookup is
 * NOT taken for a missing run: a task reported as failed can never come back,
 * so one hiccup at Cloudflare must not end it. When in doubt, it's alive.
 */
export async function runIsDead(workflow: ReportWorkflow, reportId: string): Promise<boolean> {
  try {
    const status = await readStatus(workflow, reportId);
    return status === "errored" || status === "terminated" || status === "complete";
  } catch (err) {
    return err instanceof Error && err.message.includes("instance.not_found");
  }
}

/** Terminates a report's run. A run that has already ended, or never existed, is as good as stopped. */
export async function stopRun(workflow: ReportWorkflow, reportId: string): Promise<void> {
  try {
    await inSpan("workflow terminate", about(reportId), async () => (await workflow.get(reportId)).terminate());
  } catch (err) {
    if (!(await runIsDead(workflow, reportId))) throw err;
  }
}

/** Wakes a run that waits for its starter's answer. The answer is kept for it if it isn't waiting yet. */
export async function sendSizeAnswer(workflow: ReportWorkflow, reportId: string, answer: SizeAnswer): Promise<void> {
  await sendEvent(workflow, reportId, { type: SIZE_ANSWER_EVENT, payload: answer });
}

/** Wakes a run that waits for an admin's approval. */
export async function sendApproval(workflow: ReportWorkflow, reportId: string, approval: ApprovalEvent): Promise<void> {
  await sendEvent(workflow, reportId, { type: APPROVAL_EVENT, payload: approval });
}
