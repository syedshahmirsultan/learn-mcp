import type { ServerContext } from "@modelcontextprotocol/server";
import { giveBack, lookAhead, PlanLimitError, takeUsage } from "../billing/usage";
import { confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import type { TenantContext } from "../tenant";
import { logFailure, toolError } from "../tools/errors";
import { runStatus, startRun, type ReportWorkflow } from "./runs";
import { failReport, findOpenReport, startOrFindReport, type ReportRow } from "./store";

interface Request {
  tool: string;
  year: number;
  throughYear: number;
  /** The tool's own arguments, which a confirmation is tied to. */
  args: { confirmation_token?: string };
}

/**
 * Before a report is started: does it fit in the company's plan, and if it uses
 * a large share of it, does the user agree? Null when it may start, otherwise
 * what the tool must return, having done nothing.
 *
 * A report already in progress is not asked about: it was counted when it
 * started, and calling again only finds it.
 */
export async function checkReport(ctx: TenantContext, call: ServerContext, { tool, year, throughYear, args }: Request) {
  if (await forTenant(ctx, (db) => findOpenReport(db, ctx.orgId, ctx.userId, year, throughYear), { readOnly: true })) return null;
  const ahead = await lookAhead(ctx, "reportYears", throughYear - year + 1);
  if (ahead.refusal !== null) return toolError(ahead.refusal);
  if (!ahead.large) return null;
  const years = throughYear > year ? `${year} to ${throughYear}` : String(year);
  return confirmFirst(ctx, call, { tool, args, message: `Build the sales report for ${years}.\n${ahead.line}`, word: "report" });
}

/**
 * Starts a report for the caller, or finds the one they already have in
 * progress for the same years. Shared by start_sales_report and
 * generate_sales_report, so both start exactly the same job.
 *
 * 1. Record the report in Neon as queued, for this user in this company, and
 *    count its years against the plan. Both or neither: a report the plan
 *    doesn't allow is never recorded. The report's own ID goes with the count,
 *    so calling again never counts it twice.
 * 2. Create the Workflow instance, with the report ID as its ID and the
 *    tenant envelope as its params.
 *
 * The row comes first, so the run always finds its report. If creating the
 * instance fails, the report is marked failed, so it doesn't sit "queued"
 * forever, its years are given back, and this returns null. If the answer is lost after the instance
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
): Promise<{ row: ReportRow; isNew: boolean } | { refusal: string } | null> {
  let counted: string | undefined;
  let begun: { row: ReportRow; isNew: boolean };
  try {
    begun = await forTenant(ctx, async (db) => {
      const found = await startOrFindReport(db, ctx.orgId, ctx.userId, year, throughYear);
      if (found.row.status === "queued") {
        const refusal = await takeUsage(ctx, "reportYears", throughYear - year + 1, found.row.report_id);
        if (refusal) throw new PlanLimitError(refusal);
        if (found.isNew) counted = found.row.report_id;
      }
      return found;
    });
  } catch (err) {
    if (err instanceof PlanLimitError) return { refusal: err.message };
    // Counted, but perhaps not saved. If it was saved, the next call counts it again.
    if (counted) await giveBack(ctx, counted);
    throw err;
  }
  const { row, isNew } = begun;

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
      await giveBack(ctx, row.report_id);
      return null;
    }
  }
  return { row, isNew };
}
