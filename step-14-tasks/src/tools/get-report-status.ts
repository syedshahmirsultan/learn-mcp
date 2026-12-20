import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/tenant";
import { runStatus, type ReportWorkflow } from "../reports/runs";
import { findVisibleReport, type ReportRow } from "../reports/store";
import { summarize, Summary, summaryLines } from "../reports/summary";
import type { TenantContext } from "../tenant";
import { guard, toolError } from "./errors";

const Output = z.object({
  report_id: z.string(),
  year: z.number().int(),
  status: z
    .enum(["queued", "running", "awaiting_approval", "published", "refused", "expired", "failed"])
    .describe(
      "queued or running: still being built. awaiting_approval: built, and waiting for a company admin to approve it. published: approved. refused: stopped because someone lost the right to it. expired: nobody approved it in time. failed: a step kept failing.",
    ),
  finished: z.boolean().describe("true when the report is no longer being built: it is ready, or it stopped."),
  current_step: z.string().nullable().describe("The last step of the run that reported progress, such as read-page-2."),
  pages_done: z.number().int(),
  pages_total: z.number().int().nullable().describe("null until the run has counted the pages."),
  error: z.string().nullable().describe("Why it stopped, when refused, expired or failed."),
  started_by_you: z.boolean().describe("false when an admin looks at a colleague's report."),
  started_at: z.string().describe("ISO 8601, UTC."),
  updated_at: z.string().describe("ISO 8601, UTC."),
  published_at: z.string().nullable().describe("ISO 8601, UTC. When a company admin approved it; null until then."),
  summary: Summary.nullable().describe("A short summary, once the report has been built. null before that, or if it stopped."),
});

/**
 * Read-only: where one sales report has got to, and a short summary once it
 * is built. It reads the report's row in Neon (the lasting record), and asks
 * Cloudflare for the run's live status only to catch a run that died without
 * recording why.
 *
 * Who may see a report: the user who started it, and the company's admins
 * (who approve reports). Everyone else, in this company or another, gets the
 * same "no such report" as for an ID that doesn't exist.
 */
export function registerGetReportStatus(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "How far a sales report started with start_sales_report has come: its status, the step it is on, pages read, any error and, once it is built, a short summary (revenue, orders, best month, top 3 products and customers). " +
        "Leave out report_id for the user's most recent report. Users see their own reports; company admins can also see colleagues' reports. " +
        "If it is still being built, tell the user how far it is and check again in about 30 seconds, not in a loop. " +
        "A built report waits up to 7 days for a company admin to approve it with approve_report; show the summary to the user before anyone approves it.",
      inputSchema: z.strictObject({
        report_id: z
          .uuid({ error: "report_id must be the ID start_sales_report returned." })
          .optional()
          .describe("The ID start_sales_report returned. Leave out for the user's most recent report."),
      }),
      outputSchema: Output,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    guard("get_report_status", async ({ report_id }: { report_id?: string }) => {
      const row = await forTenant(ctx, (db) => findVisibleReport(db, ctx.orgId, ctx.userId, ctx.role === "admin", report_id ?? null), { readOnly: true });
      if (!row) {
        return toolError(
          report_id
            ? "There is no report with this ID that the user can see in this company. Check the ID, or leave it out for their most recent report."
            : "The user hasn't started any sales reports in this company. start_sales_report starts one.",
        );
      }

      let error = row.error;
      // Still being built by the row's account, but the run itself has ended
      // (or is gone): it died without recording why. Say so instead of
      // letting the model wait for ever.
      if (row.status === "queued" || row.status === "running") {
        const run = await runStatus(workflow, row.report_id);
        if (run === "errored" || run === "terminated" || run === "complete" || run === "unknown") {
          error = "The report's background run has stopped without finishing it. Start a new report with start_sales_report.";
        }
      }
      const out = toOutput(row, ctx.userId, error);
      return { content: [{ type: "text" as const, text: describe(out) }], structuredContent: out };
    }),
  );
}

type Out = z.infer<typeof Output>;

function toOutput(row: ReportRow, userId: string, error: string | null): Out {
  const stopped = error !== null;
  return {
    report_id: row.report_id,
    year: row.year,
    status: row.status,
    finished: stopped || !(row.status === "queued" || row.status === "running"),
    current_step: row.current_step,
    pages_done: row.pages_done,
    pages_total: row.pages_total,
    error,
    started_by_you: row.started_by === userId,
    started_at: new Date(row.created_at).toISOString(),
    updated_at: new Date(row.updated_at).toISOString(),
    published_at: row.published_at ? new Date(row.published_at).toISOString() : null,
    summary: row.report && (row.status === "awaiting_approval" || row.status === "published") ? summarize(row.report) : null,
  };
}

function describe(o: Out): string {
  const who = o.started_by_you ? "" : " (started by a colleague)";
  const head = `Sales report ${o.report_id} for ${o.year}${who}`;
  if (o.error) return `${head} has stopped: ${o.error}`;
  if (o.status === "queued") return `${head} is starting. Check again in about 30 seconds.`;
  if (o.status === "running") {
    const pages = o.pages_total === null ? "counting the orders" : `${o.pages_done} of ${o.pages_total} pages of orders read`;
    return `${head} is being built: ${pages} (step ${o.current_step ?? "start"}). Check again in about 30 seconds.`;
  }
  const lines = [
    o.status === "published" ? `${head} was approved and published on ${o.published_at}.` : `${head} is built and waiting for a company admin to approve it with approve_report.`,
    ...summaryLines(o.summary!),
  ];
  return lines.join("\n");
}
