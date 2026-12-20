import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { failReport, startOrFindReport } from "../reports/store";
import { runStatus, startRun, type ReportWorkflow } from "../reports/runs";
import type { TenantContext } from "../tenant";
import { guardWrite, logFailure, toolError } from "./errors";

const Output = z.object({
  report_id: z.string().describe("The report's ID, which is also its run ID. get_report_status takes it."),
  year: z.number().int(),
  status: z.enum(["queued", "running"]).describe("queued: the run is starting. running: it is reading the orders."),
  already_started: z.boolean().describe("true when the user already had a report for this year in progress: this is that one, and no second run was started."),
});

/**
 * Starts a sales report for a year: the generate_sales_report Workflow
 * (src/reports/workflow.ts) does the work in the background, and this tool
 * answers straight away with the report's ID.
 *
 * 1. Record the report in Neon as queued, for this user in this company
 *    (or find the one they already have in progress for that year).
 * 2. Create the Workflow instance, with the report ID as its ID and the
 *    tenant envelope as its params.
 *
 * The row comes first, so the run always finds its report. If creating the
 * instance fails, the report is marked failed, so it doesn't sit "queued"
 * forever. If the answer is lost after the instance was created, calling
 * again finds the same report and the same run.
 *
 * Any member may start one: a report only reads the company's sales.
 */
export function registerStartSalesReport(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  const thisYear = new Date().getUTCFullYear();
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Start building the user's company's sales report for one calendar year, in the background: total revenue, orders and units, every month, and the top 10 products and customers. " +
        "It returns a report ID straight away, BEFORE the report is ready: tell the user it has started, then use get_report_status to follow it (usually under a minute). " +
        "If the user already has a report for that year in progress, it returns that one instead of starting another, so it is safe to call again. " +
        "For a quick answer about sales, use get_sales_summary or answer_business_question instead. Only start a report when the user asks for one.",
      inputSchema: z.strictObject({
        year: z
          .number({ error: "year must be a whole number, such as 2025." })
          .int({ error: "year must be a whole number, such as 2025." })
          .min(2000, { error: "year must be 2000 or later." })
          .max(thisYear, { error: `year can't be after ${thisYear}.` })
          .describe("The calendar year to report on, such as 2025. If the user doesn't say, ask which year."),
      }),
      outputSchema: Output,
      // It writes (a report row and a run), so not read-only; it only ADDS, so
      // not destructive. The same user and year again returns the run already
      // in progress (idempotent). Only this server's own database and Workflow
      // (not open-world).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "start_sales_report", "get_report_status", async ({ year }: { year: number }) => {
      const { row, isNew } = await forTenant(ctx, (db) => startOrFindReport(db, ctx.orgId, ctx.userId, year));

      // A report already in progress keeps its run. Only a queued one whose
      // run was never created (an earlier call broke in between) needs one now.
      const needsRun = isNew || (row.status === "queued" && (await runStatus(workflow, row.report_id)) === "unknown");
      if (needsRun) {
        try {
          await startRun(workflow, ctx, row.report_id, year);
        } catch (err) {
          logFailure("start_sales_report", err);
          await forTenant(ctx, (db) =>
            failReport(db, ctx.orgId, row.report_id, "The report's background run could not be started. Start a new report to try again."),
          ).catch((e) => logFailure("start_sales_report", e));
          return toolError(
            "start_sales_report could not start the report's background run just now, so no report is being built. Wait a moment and call it once more; if it fails again, tell the user the report service is unavailable.",
          );
        }
      }

      const status = row.status === "running" ? "running" : "queued";
      const text = isNew
        ? `Started the ${year} sales report (ID ${row.report_id}). It is being built in the background and is NOT ready yet. Check it with get_report_status in about 30 seconds.`
        : `The user already has a ${year} sales report in progress (ID ${row.report_id}), so no second one was started. Check it with get_report_status.`;
      return {
        content: [{ type: "text" as const, text }],
        structuredContent: { report_id: row.report_id, year, status, already_started: !isNew },
      };
    }),
  );
}
