import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { APPROVAL_EVENT, type ApprovalEvent } from "../reports/report";
import type { ReportWorkflow } from "../reports/runs";
import { findVisibleReport, isOpen } from "../reports/store";
import { requiresRole, type TenantContext } from "../tenant";
import { guardWrite, logFailure, toolError } from "./errors";

const Output = z.object({
  report_id: z.string(),
  status: z.enum(["approval_sent", "already_published"]).describe(
    "approval_sent: the run has the approval and publishes the report within seconds, after checking the rights again. already_published: it was approved before; nothing was sent.",
  ),
});

/**
 * Admin-only: approves a built sales report, so its run publishes it.
 *
 * The run is waiting in step.waitForEvent (src/reports/workflow.ts). This
 * tool sends it the approval event, naming the approver from THIS call's
 * verified token. It doesn't publish anything itself: the run's publish step
 * checks again, right before publishing, that the approver is still an admin
 * and the starter still a member, and refuses the report if not.
 *
 * Sending twice is harmless: the first event wakes the run, and once the
 * report is published the publish step changes nothing more.
 */
export function registerApproveReport(server: McpServer, ctx: TenantContext, workflow: ReportWorkflow): void {
  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve a built sales report so it is published. Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "The report must be built and waiting for approval: check with get_report_status first, and show the user its summary. " +
        "Only call this when an admin has clearly said to approve that report; never approve on your own. " +
        "It answers straight away; the report is published within seconds, unless someone lost the right to it. Confirm with get_report_status.",
      inputSchema: z.strictObject({
        report_id: z.uuid({ error: "report_id must be the ID start_sales_report returned." }).describe("The report to approve, as get_report_status shows it."),
        ...confirmationInput,
      }),
      outputSchema: Output,
      // It changes a report's state (not read-only) but removes nothing (not
      // destructive). Approving again changes nothing more (idempotent). Only
      // this server's own Workflow and database (not open-world).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "approve_report", "get_report_status", async (args: { report_id: string; confirmation_token?: string }, call) => {
      const { report_id } = args;
      // The role from step 4, read from the membership table on THIS request.
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);

      // An admin may approve any report in their company, their own included.
      const row = await forTenant(ctx, (db) => findVisibleReport(db, ctx.orgId, ctx.userId, true, report_id), { readOnly: true });
      if (!row) return toolError("There is no report with this ID in this company. Check the ID with get_report_status.");

      if (row.status === "published") {
        return result(report_id, "already_published", `Report ${report_id} was already approved and published. Nothing was sent.`);
      }
      if (isOpen(row)) {
        return toolError(`Report ${report_id} is still being built, so it can't be approved yet. Check with get_report_status in about 30 seconds, show the user the summary, then approve it.`);
      }
      if (row.status !== "awaiting_approval") {
        return toolError(`Report ${report_id} has ended (${row.status}) and can't be approved: ${row.error ?? ""} Start a new report with start_sales_report.`);
      }

      const years = row.through_year && row.through_year !== row.year ? `${row.year} to ${row.through_year}` : `${row.year}`;
      const message = `Approve the ${years} sales report, started by ${row.started_by === ctx.userId ? "you" : "a colleague"}, and publish it to your company. A published report can't be unpublished.\nReport ID: ${report_id}`;
      const stop = await confirmFirst(ctx, call, { tool: "approve_report", args, message, word: "approve" });
      if (stop) return stop;

      const approval: ApprovalEvent = { approverUserId: ctx.userId, requestId: ctx.requestId };
      try {
        const run = await workflow.get(report_id);
        await run.sendEvent({ type: APPROVAL_EVENT, payload: approval });
      } catch (err) {
        logFailure("approve_report", err);
        return toolError(
          `The approval could not be delivered to report ${report_id}'s run just now. Check with get_report_status: if it is still waiting for approval, try approve_report once more; if it says the run stopped, start a new report.`,
        );
      }
      return result(report_id, "approval_sent", `Approved report ${report_id}. It will be published within seconds, after the rights are checked again. Confirm with get_report_status.`);
    }),
  );
}

function result(report_id: string, status: z.infer<typeof Output>["status"], text: string) {
  return { content: [{ type: "text" as const, text }], structuredContent: { report_id, status } };
}
