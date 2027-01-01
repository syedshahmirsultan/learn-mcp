import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput } from "../confirm";
import { beginReport, checkReport } from "../reports/begin";
import { MAX_YEARS } from "../reports/report";
import type { ReportWorkflow } from "../reports/runs";
import { supportsForms, supportsTasks } from "../tasks";
import { taskFor } from "../tasks/report-task";
import type { TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite, toolError } from "./errors";
import { yearInput } from "./start-sales-report";

/**
 * The yearly sales report as an MCP task. Listed only to clients that support
 * Tasks (one-report-tool.ts); every other client sees start_sales_report. It starts the same Workflow as
 * start_sales_report, then answers in one of two ways:
 * - to a client that supports Tasks: a task handle. The client follows it
 *   with tasks/get and hands the model the finished report by itself;
 * - to any other client that calls it all the same: the report's ID, to follow with get_report_status.
 *
 * It can also cover several years (through_year). Such a report also asks the
 * user to confirm its size, once the orders are counted, through the task, so it needs a client that
 * supports Tasks and can show a form.
 *
 * No outputSchema, on purpose: a tool that declares one must always return
 * structured content, and the SDK then refuses a task handle.
 */
export function registerGenerateSalesReport(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a yearly sales report",
      description:
        "Build the user's company's sales report for one calendar year, or for several in a row with through_year: total revenue, orders and units, every month, and the top 10 products and customers. " +
        "It takes up to a few minutes, and the finished report comes back by itself. If this returns a report ID instead, the report is NOT ready yet: tell the user it has started, then follow it with get_report_status. " +
        "A report over more than one year asks the user to confirm its size before it is built. " +
        "If the user already has a report for the same years in progress, it returns that one instead of starting another, so it is safe to call again. " +
        "It counts towards the report years of the company's plan. If that uses a large share of the month, the user is asked to confirm first. " +
        "For a quick answer about sales, use get_sales_summary or answer_business_question instead. Only generate a report when the user asks for one, now or earlier, such as 'when we reach the monthly target, start the yearly report'.",
      inputSchema: z.strictObject({
        year: yearInput(),
        through_year: z
          .number({ error: "through_year must be a whole number, such as 2025." })
          .int({ error: "through_year must be a whole number, such as 2025." })
          .min(2000, { error: "through_year must be 2000 or later." })
          .max(2100, { error: "through_year must be 2100 or earlier." })
          .optional()
          .describe(`The last calendar year to cover, for a report over several years: at most ${MAX_YEARS} years in all. Leave out for one year.`),
        ...confirmationInput,
      }),
      // As for start_sales_report: it only adds, and repeating it is safe.
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The standard MCP Apps link to the widget. Hosts without apps ignore it.
      _meta: { ui: { resourceUri: widgetUri("task-status") } },
    },
    (args, call) =>
      guardWrite(ctx, "generate_sales_report", "get_report_status", async (input: { year: number; through_year?: number; confirmation_token?: string }, call): Promise<CallToolResult> => {
        const { year, through_year: throughYear = year } = input;
        const thisYear = new Date().getUTCFullYear();
        if (throughYear < year) return toolError("through_year can't be before year. Swap them and call again.");
        if (throughYear > thisYear) return toolError(`through_year can't be after ${thisYear}.`);
        if (throughYear - year >= MAX_YEARS) return toolError(`One report covers at most ${MAX_YEARS} years. Ask the user for a shorter period, or generate several reports.`);
        if (throughYear > year && !(supportsTasks(call) && supportsForms(call))) {
          return toolError(
            "A report over more than one year has to be confirmed by the user first, and this app can't show that question. Nothing was started. Offer the user one report per year instead, and call again without through_year.",
          );
        }
        const stop = await checkReport(ctx, call, { tool: "generate_sales_report", year, throughYear, args: input });
        // As for a task below: the type doesn't know input_required, and the SDK passes it on.
        if (stop) return stop as CallToolResult;
        const begun = await beginReport(ctx, workflow, "generate_sales_report", year, throughYear);
        if (!begun) {
          return toolError(
            "generate_sales_report could not start the report's background run just now, so no report is being built. Wait a moment and call it once more; if it fails again, tell the user the report service is unavailable.",
          );
        }
        if ("refusal" in begun) return toolError(begun.refusal);
        const { row, isNew } = begun;
        // The row and its run both exist by now, so the client's first
        // tasks/get will find the task. The SDK's type for a tool's result
        // has no "task" kind, but it passes one through unchanged.
        if (supportsTasks(call)) return { resultType: "task", content: [], ...taskFor(row) } as CallToolResult;

        const text = isNew
          ? `Started the ${year} sales report (ID ${row.report_id}). It is being built in the background and is NOT ready yet. Check it with get_report_status in about 30 seconds.`
          : `The user already has a ${year} sales report in progress (ID ${row.report_id}), so no second one was started. Check it with get_report_status.`;
        return { content: [{ type: "text", text }], structuredContent: { report_id: row.report_id, year, already_started: !isNew } };
      })(args, call),
  );
}
