import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmationOutput, confirmFirst } from "../confirm";
import { tenantEnvelope, type TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { markdownTable } from "../sales/format";
import { publishAfter, type EventQueue } from "../events/queue";
import { duplicateProduct, insertOrder, orderDateProblem, OrderInputError, previewOrder, todayUtc, type CreatedOrder } from "../sales/create-order";
import { guardWrite, toolError } from "./errors";
import { lineOf, UntrustedNote } from "./inputs";
import { marked, oneLine, UNTRUSTED } from "../untrusted";

// strictObject: an unknown field (say, a unit_price the model made up) is an
// error, not silently dropped, so the model learns it can't set prices.
export const Line = z.strictObject({
  product: lineOf("Each item's product name", 1, 120).describe("The product's exact name, any case, e.g. 'Green Tea (100 bags)'."),
  quantity: z
    .number({ error: "quantity must be a whole number from 1 to 10000." })
    .int({ error: "quantity must be a whole number, such as 3." })
    .min(1, { error: "quantity must be at least 1." })
    .max(10_000, { error: "quantity can be at most 10000 per line." })
    .describe("How many units, 1 to 10000."),
});

export const CustomerEmail = z
  .email({ error: "customerEmail must be an email address, such as ayesha@khanstationers.pk." })
  .max(254, { error: "customerEmail can be at most 254 characters." })
  .describe("The customer's email, exactly as on file (any case). Ask the user if you aren't sure.");

export const OrderDate = z.iso
  .date({ error: "orderDate must be a date written YYYY-MM-DD, such as 2026-12-09." });

export const CreateOrderOutput = z.object({
  untrusted_text: UntrustedNote,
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

/**
 * create_order's own output: the saved order, or the question that comes first
 * when the app has no forms. All optional, because a schema has to be one
 * object here, and the two answers share no field.
 */
const OrderOrQuestion = CreateOrderOutput.partial().extend(confirmationOutput);

/** What create_order and submit_draft return for a saved order. */
export function orderResult(order: CreatedOrder, note = "") {
  const text =
    `Created order ${order.order_no} for ${oneLine(order.customer)} on ${order.order_date}, total ${order.total.toLocaleString("en-US")}.${note && ` ${note}`}\n\n` +
    markdownTable(order.lines);
  return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, ...order } };
}

/** What the user reads before an order is recorded. Without prices when they couldn't be looked up. */
export function orderSummary(
  action: string,
  customer: string,
  date: string,
  lines: { product: string; quantity: number; unit_price?: number; line_total?: number }[],
  total?: number,
) {
  const n = (value: number) => value.toLocaleString("en-US");
  return [
    `${action} for ${oneLine(customer)}, dated ${date}:`,
    ...lines.map((l) => `- ${n(l.quantity)} x ${oneLine(l.product)}${l.unit_price === undefined ? "" : ` at ${n(l.unit_price)} = ${n(l.line_total!)}`}`),
    total === undefined ? "Each line gets its product's list price at that moment." : `Total: ${n(total)}`,
    "No tool can change or cancel an order once it is recorded.",
  ].join("\n");
}

/**
 * Writes: records one new order and its lines for the caller's company, in a
 * single transaction (src/sales/create-order.ts). Each line's unit_price is
 * copied from the product's current list price.
 */
export function registerCreateOrder(server: McpServer, ctx: TenantContext, events: EventQueue): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a NEW sales order for the user's company: one customer (by email) and 1 to 20 lines of product and quantity. " +
        "Each line is priced at the product's current list price; you can't set prices. The order gets the next order number (SO-...). " +
        "Only call this when the user has clearly asked to record an order and has given and confirmed the customer, products and quantities; this saves real data. " +
        "If any detail is missing, or the user wants to fill it in themselves, call open_order_form instead, which shows an order form (the form calls this tool when they submit). " +
        "If the user is building the order over several messages, use add_to_draft and submit_draft instead. " +
        "If a call fails with a database error, check with list_orders before calling again, so the same order isn't recorded twice.",
      inputSchema: z.strictObject({
        customerEmail: CustomerEmail,
        items: z
          .array(Line, { error: "items must be a list of { product, quantity }." })
          .min(1, { error: "An order needs at least 1 item." })
          .max(20, { error: "An order can have at most 20 items; split a bigger one into several orders." })
          .describe("The products ordered, each with a quantity. Each product at most once."),
        orderDate: OrderDate
          .optional()
          .describe("Optional. The order's date, YYYY-MM-DD. Defaults to today (UTC). It can't be in the future."),
        ...confirmationInput,
      }),
      outputSchema: OrderOrQuestion,
      // It writes (not read-only), but only ADDS rows, never changes or
      // removes existing ones (not destructive). Calling it twice records two
      // orders (not idempotent). It only touches this server's database
      // (not open-world).
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guardWrite(ctx, "create_order", "list_orders (filter by the customer)", async (args, call) => {
      const { customerEmail, items, orderDate } = args;
      // Checks the schema can't express. Nothing has been saved yet.
      const date = orderDate ?? todayUtc();
      const problem = duplicateProduct(items) ?? orderDateProblem(date);
      if (problem) return toolError(problem);

      let order;
      try {
        const preview = await forTenant(ctx, (db) => previewOrder(db, ctx.orgId, { customerEmail, items, orderDate: date }), { readOnly: true });
        const message = orderSummary("Record a new order", `${preview.customer} (${customerEmail})`, date, preview.lines, preview.total);
        const stop = await confirmFirst(ctx, call, { tool: "create_order", args, message, word: "record", questionIsAnswer: true });
        if (stop) return stop;

        const tenant = tenantEnvelope(ctx);
        order = await publishAfter(tenant, events, () => forTenant(ctx, (db) => insertOrder(db, tenant, { customerEmail, items, orderDate: date })));
      } catch (err) {
        // A problem the user can fix: the transaction rolled back, nothing was saved.
        if (err instanceof OrderInputError) return toolError(`${err.message} Nothing was saved.`);
        throw err;
      }

      return orderResult(order);
    }),
  );
}
