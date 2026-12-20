import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { beginReport } from "../reports/begin";
import type { ReportWorkflow } from "../reports/runs";
import { supportsTasks } from "../tasks";
import { taskFor } from "../tasks/report-task";
import type { TenantContext } from "../tenant";
import { guardWrite, toolError } from "./errors";
import { yearInput } from "./start-sales-report";

/**
 * The yearly sales report as an MCP task. It starts the same Workflow as
 * start_sales_report, then answers in one of two ways:
 * - to a client that supports Tasks: a task handle. The client follows it
 *   with tasks/get and hands the model the finished report by itself;
 * - to any other client: the report's ID, to follow with get_report_status.
 *
 * No outputSchema, on purpose: a tool that declares one must always return
 * structured content, and the SDK then refuses a task handle.
 */
export function registerGenerateSalesReport(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a yearly sales report",
      description:
        "Build the user's company's sales report for one calendar year: total revenue, orders and units, every month, and the top 10 products and customers. Use this one rather than start_sales_report. " +
        "It takes up to a few minutes. In an app that supports tasks, the finished report comes back by itself. Otherwise this returns a report ID straight away, BEFORE the report is ready: tell the user it has started, then follow it with get_report_status. " +
        "If the user already has a report for that year in progress, it returns that one instead of starting another, so it is safe to call again. " +
        "For a quick answer about sales, use get_sales_summary or answer_business_question instead. Only generate a report when the user asks for one.",
      inputSchema: z.strictObject({ year: yearInput() }),
      // As for start_sales_report: it only adds, and repeating it is safe.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    (args, call) =>
      guardWrite(ctx, "generate_sales_report", "get_report_status", async ({ year }: { year: number }): Promise<CallToolResult> => {
        const begun = await beginReport(ctx, workflow, "generate_sales_report", year);
        if (!begun) {
          return toolError(
            "generate_sales_report could not start the report's background run just now, so no report is being built. Wait a moment and call it once more; if it fails again, tell the user the report service is unavailable.",
          );
        }
        const { row, isNew } = begun;
        // The row and its run both exist by now, so the client's first
        // tasks/get will find the task. The SDK's type for a tool's result
        // has no "task" kind, but it passes one through unchanged.
        if (supportsTasks(call)) return { resultType: "task", content: [], ...taskFor(row) } as CallToolResult;

        const text = isNew
          ? `Started the ${year} sales report (ID ${row.report_id}). It is being built in the background and is NOT ready yet. Check it with get_report_status in about 30 seconds.`
          : `The user already has a ${year} sales report in progress (ID ${row.report_id}), so no second one was started. Check it with get_report_status.`;
        return { content: [{ type: "text", text }], structuredContent: { report_id: row.report_id, year, already_started: !isNew } };
      })(args),
  );
}
