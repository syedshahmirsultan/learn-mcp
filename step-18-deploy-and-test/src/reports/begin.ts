import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";
import { logFailure } from "../tools/errors";
import { runStatus, startRun, type ReportWorkflow } from "./runs";
import { failReport, startOrFindReport, type ReportRow } from "./store";

/**
 * Starts a report for the caller, or finds the one they already have in
 * progress for the same years. Shared by start_sales_report and
 * generate_sales_report, so both start exactly the same job.
 *
 * 1. Record the report in Neon as queued, for this user in this company.
 * 2. Create the Workflow instance, with the report ID as its ID and the
 *    tenant envelope as its params.
 *
 * The row comes first, so the run always finds its report. If creating the
 * instance fails, the report is marked failed, so it doesn't sit "queued"
 * forever, and this returns null. If the answer is lost after the instance
 * was created, calling again finds the same report and the same run.
 *
 * When this returns a row, the row is committed and the run exists, so the
 * report's ID can be handed out: a lookup of it will find the report.
 */
export async function beginReport(
  ctx: TenantContext,
  workflow: ReportWorkflow,
  tool: string,
  year: number,
  throughYear = year,
): Promise<{ row: ReportRow; isNew: boolean } | null> {
  const { row, isNew } = await forTenant(ctx, (db) => startOrFindReport(db, ctx.orgId, ctx.userId, year, throughYear));

  // A report already in progress keeps its run. Only a queued one whose
  // run was never created (an earlier call broke in between) needs one now.
  const needsRun = isNew || (row.status === "queued" && (await runStatus(workflow, row.report_id)) === "unknown");
  if (needsRun) {
    try {
      await startRun(workflow, ctx, row.report_id, year, throughYear);
    } catch (err) {
      logFailure(tool, err);
      await forTenant(ctx, (db) =>
        failReport(db, ctx.orgId, row.report_id, "The report's background run could not be started. Start a new report to try again."),
      ).catch((e) => logFailure(tool, e));
      return null;
    }
  }
  return { row, isNew };
}
