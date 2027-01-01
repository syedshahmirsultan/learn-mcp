import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { hasOrders } from "../sales/has-data";
import { salesSummary } from "../sales/summary";
import { GROUPING_NAMES } from "../sales/totals";
import { guard, toolError } from "./errors";
import { orderDay, UntrustedNote } from "./inputs";
import { marked, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";

const Cell = z.union([z.string(), z.number(), z.null()]);
const SummaryOutput = z.object({
  untrusted_text: UntrustedNote,
  groupBy: z.enum(GROUPING_NAMES),
  from: z.string().nullable(),
  to: z.string().nullable(),
  total: z.object({
    orders: z.number().int().describe("All orders in the date range."),
    revenue: z.number().describe("All revenue in the date range, not just the rows shown."),
  }),
  groups: z.number().int().describe("How many months, products or customers have sales in the range."),
  rows: z.array(z.record(z.string(), Cell)).describe("At most limit rows: products and customers by revenue, highest first; months in calendar order from the start of the range. Money is in the company's currency."),
});

/**
 * Read-only: sales totals grouped by month, product or customer, for a date
 * range (src/sales/totals.ts). The only tool for these three rankings:
 * answer_business_question has the other questions.
 *
 * In a host that supports MCP Apps the result also renders as the SalesChart
 * widget (widgets/sales-chart): a bar chart of the rows' revenue. At most 50
 * rows, so the payload stays a few KB.
 */
export function registerGetSalesSummary(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "SEE ONE TREND OR RANKING AS A CHART: shows the user one bar chart of their company's sales totals, grouped by month, product or customer. " +
        "Pick this when one chart answers the question: 'chart revenue by month this year', 'how did sales trend since March?', 'which products sell best?', 'who are our top customers?', 'plot sales per customer for Q2'. " +
        "groupBy month = a trend over time (orders and revenue per month, in calendar order); groupBy product = a ranking by revenue with units; groupBy customer = a ranking by revenue with orders. " +
        "Returns the overall totals for the range and at most limit rows (products and customers highest revenue first; months from the start of the range), plus the number of groups, so a long range still fits. " +
        "Not for several figures on one screen, a comparison with an earlier period, or a period such as last quarter (use show_dashboard). Not for listing individual orders (use list_orders, a table) or entering an order (use open_order_form). " +
        "In clients that show apps the user sees the chart: pick the grouping that answers the question, and add your own one- or two-sentence reading of it rather than repeating the numbers.",
      inputSchema: z.strictObject({
        groupBy: z.enum(GROUPING_NAMES).describe("Group totals by month, product or customer."),
        from: orderDay("First order date"),
        to: orderDay("Last order date"),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be at least 1." })
          .max(50, { error: "limit can be at most 50." })
          .default(12)
          .describe("How many rows to return, 1 to 50. Default 12 (a year of months)."),
      }),
      outputSchema: SummaryOutput,
      ...needsScope("sales:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The standard MCP Apps link to the widget. Hosts without apps ignore it.
      _meta: { ui: { resourceUri: widgetUri("sales-chart") } },
    },
    guard("get_sales_summary", async ({ groupBy, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
      }
      const range = [ctx.orgId, from ?? null, to ?? null];
      const { total, groups, rows, hasData } = await forTenant(
        ctx,
        async (db) => ({
          ...(await salesSummary(db, ctx.orgId, groupBy, from ?? null, to ?? null, limit)),
          hasData: await hasOrders(db, ctx.orgId),
        }),
        { readOnly: true },
      );
      const period = from || to ? `${from ?? "start"} to ${to ?? "latest"}` : "all dates";
      const heading = `Sales by ${groupBy}, ${period}`;
      let text: string;
      if (!hasData) text = `${heading}\n\n${NO_DATA_HINT}`;
      else if (total.orders === 0) text = `${heading}\n\nNo orders in this date range.`;
      else {
        const shown = rows.length < groups ? `Showing ${rows.length} of ${groups} ${groupBy === "month" ? "months" : `${groupBy}s`}.` : "";
        text = `${heading}: ${total.orders.toLocaleString("en-US")} orders, revenue ${total.revenue.toLocaleString("en-US")}. ${shown}\n\n${markdownTable(rows)}`;
      }
      return {
        content: [{ type: "text" as const, text: marked(text) }],
        structuredContent: { untrusted_text: UNTRUSTED, groupBy, from: from ?? null, to: to ?? null, total, groups, rows },
      };
    }),
  );
}
