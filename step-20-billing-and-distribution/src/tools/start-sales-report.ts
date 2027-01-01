import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput } from "../confirm";
import { beginReport, checkReport } from "../reports/begin";
import type { ReportWorkflow } from "../reports/runs";
import type { TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite, toolError } from "./errors";

/** The year to report on: the input of start_sales_report and generate_sales_report. */
export function yearInput() {
  const thisYear = new Date().getUTCFullYear();
  return z
    .number({ error: "year must be a whole number, such as 2025." })
    .int({ error: "year must be a whole number, such as 2025." })
    .min(2000, { error: "year must be 2000 or later." })
    .max(thisYear, { error: `year can't be after ${thisYear}.` })
    .describe("The calendar year to report on, such as 2025. If the user doesn't say, ask which year.");
}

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
 * src/reports/begin.ts does the starting. This is the fallback for clients
 * without the Tasks extension, and only they see it (one-report-tool.ts).
 *
 * Any member may start one: a report only reads the company's sales.
 */
export function registerStartSalesReport(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a yearly sales report",
      description:
        "Start building the user's company's sales report for one calendar year, in the background: total revenue, orders and units, every month, and the top 10 products and customers. " +
        "It returns a report ID straight away, BEFORE the report is ready: tell the user it has started, then use get_report_status to follow it (usually under a minute). " +
        "One report covers one year: for several years, start one for each. " +
        "If the user already has a report for that year in progress, it returns that one instead of starting another, so it is safe to call again. " +
        "It counts towards the report years of the company's plan. If that uses a large share of the month, the user is asked to confirm first. " +
        "For a quick answer about sales, use get_sales_summary or answer_business_question instead. Only start a report when the user asks for one, now or earlier, such as 'when we reach the monthly target, start the yearly report'.",
      inputSchema: z.strictObject({
        year: yearInput(),
        ...confirmationInput,
      }),
      outputSchema: Output,
      // It writes (a report row and a run), so not read-only; it only ADDS, so
      // not destructive. The same user and year again returns the run already
      // in progress (idempotent). Only this server's own database and Workflow
      // (not open-world).
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The standard MCP Apps link to the widget. Hosts without apps ignore it.
      _meta: { ui: { resourceUri: widgetUri("task-status") } },
    },
    guardWrite(ctx, "start_sales_report", "get_report_status", async (args: { year: number; confirmation_token?: string }, call) => {
      const { year } = args;
      const stop = await checkReport(ctx, call, { tool: "start_sales_report", year, throughYear: year, args });
      if (stop) return stop;
      const begun = await beginReport(ctx, workflow, "start_sales_report", year);
      if (!begun) {
        return toolError(
          "start_sales_report could not start the report's background run just now, so no report is being built. Wait a moment and call it once more; if it fails again, tell the user the report service is unavailable.",
        );
      }
      if ("refusal" in begun) return toolError(begun.refusal);
      const { row, isNew } = begun;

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
