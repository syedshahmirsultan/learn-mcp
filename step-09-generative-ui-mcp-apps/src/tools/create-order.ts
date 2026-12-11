import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { markdownTable } from "../sales/format";
import { insertOrder, OrderInputError } from "../sales/create-order";
import { guardWrite, toolError } from "./errors";

// strictObject: an unknown field (say, a unit_price the model made up) is an
// error, not silently dropped, so the model learns it can't set prices.
const Line = z.strictObject({
  product: z
    .string({ error: "Each item needs a product name." })
    .trim()
    .min(1, { error: "A product name can't be empty." })
    .max(120, { error: "A product name can be at most 120 characters." })
    .describe("The product's exact name, any case, e.g. 'Green Tea (100 bags)'."),
  quantity: z
    .number({ error: "quantity must be a whole number from 1 to 10000." })
    .int({ error: "quantity must be a whole number, such as 3." })
    .min(1, { error: "quantity must be at least 1." })
    .max(10_000, { error: "quantity can be at most 10000 per line." })
    .describe("How many units, 1 to 10000."),
});

const CreateOrderOutput = z.object({
  order_no: z.string().describe("The new order's number, e.g. SO-1120."),
  order_date: z.string().describe("YYYY-MM-DD"),
  customer: z.string(),
  lines: z.array(
    z.object({
      product: z.string(),
      quantity: z.number().int(),
      unit_price: z.number().describe("Today's list price, now frozen on this line."),
      line_total: z.number(),
    }),
  ),
  total: z.number(),
});

/** Today's date in UTC, YYYY-MM-DD. */
const todayUtc = () => new Date().toISOString().slice(0, 10);

/**
 * Writes: records one new order and its lines for the caller's company, in a
 * single transaction (src/sales/create-order.ts). Each line's unit_price is
 * copied from the product's current list price.
 */
export function registerCreateOrder(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a NEW sales order for the user's company: one customer (by email) and 1 to 20 lines of product and quantity. " +
        "Each line is priced at the product's current list price; you can't set prices. The order gets the next order number (SO-...). " +
        "Only call this when the user has clearly asked to record an order and has given and confirmed the customer, products and quantities; this saves real data. " +
        "If any detail is missing, or the user wants to fill it in themselves, call open_order_form instead, which shows an order form (the form calls this tool when they submit). " +
        "If a call fails with a database error, check with list_orders before calling again, so the same order isn't recorded twice.",
      inputSchema: z.strictObject({
        customerEmail: z
          .email({ error: "customerEmail must be an email address, such as ayesha@khanstationers.pk." })
          .max(254, { error: "customerEmail can be at most 254 characters." })
          .describe("The customer's email, exactly as on file (any case). Ask the user if you aren't sure."),
        items: z
          .array(Line, { error: "items must be a list of { product, quantity }." })
          .min(1, { error: "An order needs at least 1 item." })
          .max(20, { error: "An order can have at most 20 items; split a bigger one into several orders." })
          .describe("The products ordered, each with a quantity. Each product at most once."),
        orderDate: z.iso
          .date({ error: "orderDate must be a date written YYYY-MM-DD, such as 2026-12-09." })
          .optional()
          .describe("Optional. The order's date, YYYY-MM-DD. Defaults to today (UTC). It can't be in the future."),
      }),
      outputSchema: CreateOrderOutput,
      // It writes (not read-only), but only ADDS rows, never changes or
      // removes existing ones (not destructive). Calling it twice records two
      // orders (not idempotent). It only touches this server's database
      // (not open-world).
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guardWrite("create_order", "list_orders (filter by the customer)", async ({ customerEmail, items, orderDate }) => {
      // Checks the schema can't express. Nothing has been saved yet.
      const seen = new Set<string>();
      for (const item of items) {
        const key = item.product.toLowerCase();
        if (seen.has(key)) {
          return toolError(`"${item.product}" appears more than once. Put each product on one line and add the quantities together.`);
        }
        seen.add(key);
      }
      const date = orderDate ?? todayUtc();
      if (date > todayUtc()) return toolError(`orderDate ${date} is in the future. Use today's date or an earlier one.`);
      if (date < "2000-01-01") return toolError(`orderDate ${date} is too early. Use a date from 2000 onwards.`);

      let order;
      try {
        order = await forTenant(ctx, (db) => insertOrder(db, ctx.orgId, { customerEmail, items, orderDate: date }));
      } catch (err) {
        // A problem the user can fix: the transaction rolled back, nothing was saved.
        if (err instanceof OrderInputError) return toolError(`${err.message} Nothing was saved.`);
        throw err;
      }

      const text =
        `Created order ${order.order_no} for ${order.customer} on ${order.order_date}, total ${order.total.toLocaleString("en-US")}.\n\n` +
        markdownTable(order.lines);
      return { content: [{ type: "text" as const, text }], structuredContent: order };
    }),
  );
}
