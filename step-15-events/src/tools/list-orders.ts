import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { markdownTable } from "../sales/format";
import { BadCursorError, listOrders } from "../sales/orders";
import { guard, toolError } from "./errors";
import { widgetUri } from "../widgets/resources";

const Day = (what: string) =>
  z.iso
    .date({ error: `${what} must be a date written YYYY-MM-DD, such as 2025-03-01.` })
    .describe(`Optional. ${what}, YYYY-MM-DD, inclusive.`);

const SearchText = (what: string) =>
  z
    .string()
    .trim()
    .min(2, { error: `${what} must be at least 2 characters.` })
    .max(80, { error: `${what} can be at most 80 characters.` });

const Order = z.object({
  order_no: z.string(),
  order_date: z.string().describe("YYYY-MM-DD"),
  customer: z.string(),
  city: z.string(),
  products: z.string().describe("The products on the order, comma-separated (cut short on very large orders)."),
  lines: z.number().int(),
  units: z.number().int(),
  total: z.number().describe("The order's value: quantity times the price actually paid, summed over its lines."),
});

const ListOrdersOutput = z.object({
  orders: z.array(Order),
  nextCursor: z.string().nullable().describe("Pass as cursor to get the next page; null when there are no more orders."),
  matching: z.object({
    orders: z.number().int().describe("How many orders match the filters in all, across every page."),
    revenue: z.number().describe("The revenue of all matching orders, across every page."),
  }),
});

/**
 * Read-only: one page of the caller's company's orders, newest first, with
 * filters and a cursor for the next page (src/sales/orders.ts).
 *
 * In a host that supports MCP Apps (Claude, ChatGPT, ...) the result also
 * renders as the OrdersTable widget (widgets/orders-table), pointed at by the
 * standard _meta.ui.resourceUri. The widget reads structuredContent; the
 * model, and hosts without widgets, read the text, so both get the same page.
 * The payload stays small by design: at most 50 rows, and each order's
 * product list is cut short (src/sales/orders.ts), far below a host's
 * tool-result limit (the build-mcp-app skill budgets ~130 KB).
 */
export function registerListOrders(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "SEE INDIVIDUAL ORDERS: shows the user a table of their company's sales orders, newest first. " +
        "Pick this when the user wants to see, look up, browse or check orders themselves: 'show me last week's orders', 'what did Khan Stationers order?', 'find the orders with green tea'. " +
        "Each row is one order: number, date, customer, city, products, units and total. Filter by date range (from, to), customer (part of a name or email) and product (part of a product name), or look up one order by its number (order_no). " +
        "Each call returns one page plus the number and revenue of ALL matching orders, so you can answer 'how many' or 'how much' without paging. Only fetch the next page (pass nextCursor back as cursor, with the same filters) when the user asks for more; the table also has its own Load more button. " +
        "Not for totals, trends or rankings (use get_sales_summary, which draws a chart), and not for entering a new order (use open_order_form). " +
        "In clients that show apps the user sees the table, so don't repeat every row in your reply: summarise, or answer the question asked.",
      inputSchema: z.object({
        order_no: z
          .string()
          .trim()
          .min(1, { error: "order_no can't be empty. Leave it out to list every order." })
          .max(40, { error: "order_no can be at most 40 characters." })
          .optional()
          .describe("Optional. Only the order with exactly this number, e.g. SO-1120. Use it to look up the order an order.created event names."),
        from: Day("First order date").optional(),
        to: Day("Last order date").optional(),
        customer: SearchText("customer")
          .optional()
          .describe("Optional. Only orders from customers whose name or email contains this text, any case, e.g. 'mariam' or 'khanstationers.pk'."),
        product: SearchText("product")
          .optional()
          .describe("Optional. Only orders with at least one product whose name contains this text, any case, e.g. 'green tea'."),
        limit: z
          .number({ error: "limit must be a whole number from 1 to 50." })
          .int({ error: "limit must be a whole number from 1 to 50." })
          .min(1, { error: "limit must be at least 1." })
          .max(50, { error: "limit can be at most 50." })
          .default(20)
          .describe("Orders per page, 1 to 50. Default 20."),
        cursor: z
          .string()
          .max(200, { error: "cursor is too long: pass back the nextCursor from the previous call unchanged." })
          .optional()
          .describe("Optional. The nextCursor from the previous list_orders call, to get the next page. Leave it out for the first page."),
      }),
      outputSchema: ListOrdersOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The standard MCP Apps link to the widget. Hosts without apps ignore it.
      _meta: { ui: { resourceUri: widgetUri("orders-table") } },
    },
    guard("list_orders", async ({ order_no: orderNo, from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) {
        return toolError(`from (${from}) is after to (${to}). Swap them, or leave one out.`);
      }
      const filters = { orderNo, from, to, customer, product };
      let page;
      try {
        page = await forTenant(ctx, (db) => listOrders(db, ctx.orgId, filters, limit, cursor), { readOnly: true });
      } catch (err) {
        if (err instanceof BadCursorError) {
          return toolError(
            `That cursor can't be used here (${err.message}). Pass back nextCursor exactly as list_orders returned it, with the same filters, or leave cursor out to start from the newest orders.`,
          );
        }
        throw err;
      }

      const { orders, nextCursor, matching } = page;
      const lines = [
        matching.orders === 0
          ? "No orders match these filters."
          : `${matching.orders.toLocaleString("en-US")} matching orders, revenue ${matching.revenue.toLocaleString("en-US")}. Showing ${orders.length}${cursor ? " more" : ""}, newest first.`,
      ];
      if (orders.length) lines.push("", markdownTable(orders as unknown as Record<string, string | number>[]));
      if (nextCursor) lines.push("", `More orders: call list_orders again with the same filters and cursor "${nextCursor}".`);
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        structuredContent: { orders, nextCursor, matching },
      };
    }),
  );
}
