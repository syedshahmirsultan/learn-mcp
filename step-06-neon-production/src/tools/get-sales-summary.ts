import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Caller } from "../auth/caller";
import { forTenant } from "../db/tenant";
import { markdownTable, NO_DATA_HINT } from "../sales/format";
import { hasOrders } from "../sales/has-data";
import { salesSummary } from "../sales/summary";
import { GROUPING_NAMES } from "../sales/totals";
import { guard, toolError } from "./errors";

const Cell = z.union([z.string(), z.number(), z.null()]);
const SummaryOutput = z.object({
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

const Day = (what: string) =>
  z.iso
    .date({ error: `${what} must be a date written YYYY-MM-DD, such as 2025-03-01.` })
    .optional()
    .describe(`Optional. ${what}, YYYY-MM-DD, inclusive. Leave out for no limit.`);

/**
 * Read-only: sales totals grouped by month, product or customer, for a date
 * range. Shares its grouping SQL with answer_business_question
 * (src/sales/totals.ts), so both tools always agree.
 */
export function registerGetSalesSummary(server: McpServer, caller: Caller): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Summarize the user's company's sales for any date range, grouped by month (orders and revenue per month), product (units and revenue per product) or customer (orders and revenue per customer). " +
        "Returns the overall totals for the range and at most limit rows (products and customers: highest revenue first; months: the first months of the range, in calendar order), with the number of groups, so a long range still fits. " +
        "Use it for totals over a custom period, such as 'revenue by product from March to June'. To see individual orders use list_orders.",
      inputSchema: z.object({
        groupBy: z.enum(GROUPING_NAMES).describe("Group totals by month, product or customer."),
        from: Day("First order date"),
        to: Day("Last order date"),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be at least 1." })
          .max(50, { error: "limit can be at most 50." })
          .default(12)
          .describe("How many rows to return, 1 to 50. Default 12 (a year of months)."),
      }),
      outputSchema: SummaryOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("get_sales_summary", async ({ groupBy, from, to, limit }) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
      }
      const range = [caller.orgId, from ?? null, to ?? null];
      const { total, groups, rows, hasData } = await forTenant(
        caller,
        async (db) => ({
          ...(await salesSummary(db, caller.orgId, groupBy, from ?? null, to ?? null, limit)),
          hasData: await hasOrders(db, caller.orgId),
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
        content: [{ type: "text" as const, text }],
        structuredContent: { groupBy, from: from ?? null, to: to ?? null, total, groups, rows },
      };
    }),
  );
}
