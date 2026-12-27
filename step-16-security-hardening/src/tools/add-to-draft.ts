import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import type { TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { duplicateProduct, findCustomer, findProducts, orderDateProblem, OrderInputError } from "../sales/create-order";
import { userState } from "../state";
import { MAX_DRAFT_LINES, MAX_LINE_QUANTITY } from "../state/user-state";
import { CustomerEmail, Line, OrderDate } from "./create-order";
import { BUSY, DraftOutput, draftResult, UNFINISHED } from "./draft";
import { guardWrite, toolError } from "./errors";

/**
 * Writes, but only to the caller's own draft (their UserState object). The
 * customer and products are looked up in the company's data first, so a typo
 * is caught now, not at submit, and the draft holds the catalog's own names.
 */
export function registerAddToDraft(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Add a customer, products or an order date to the user's DRAFT order, starting a draft if there is none. Use it when the user builds an order over several messages; the draft is kept between messages and chats, and cleared after 24 hours without a change. " +
        "Each quantity is ADDED to what the draft already has for that product: if it has 2 and the user wants 3 more, send 3. " +
        "It records no order: call submit_draft for that, once the user confirms. " +
        "It can't lower a quantity, remove a line or change the customer: for that, call clear_draft and add the right details again. " +
        "If the user gives a complete order in one go, use create_order instead.",
      inputSchema: z.strictObject({
        customerEmail: CustomerEmail.optional(),
        items: z
          .array(Line, { error: "items must be a list of { product, quantity }." })
          .min(1, { error: "items can't be empty: leave it out if you have no products to add." })
          .max(MAX_DRAFT_LINES, { error: `An order can have at most ${MAX_DRAFT_LINES} items.` })
          .optional()
          .describe("Products to add, each with the quantity to ADD. Each product at most once per call."),
        orderDate: OrderDate.optional().describe(
          "Optional. The order's date, YYYY-MM-DD. Leave it out to use the day the draft is submitted. It can't be in the future.",
        ),
      }),
      outputSchema: DraftOutput,
      // It writes (not read-only) and only ever adds to the draft (not
      // destructive). The same call twice adds the quantity twice (not
      // idempotent). It only touches this server's own data (not open-world).
      ...needsScope("sales:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guardWrite(ctx, "add_to_draft", "view_draft", async ({ customerEmail, items, orderDate }) => {
      if (!customerEmail && !items && !orderDate) {
        return toolError("Nothing to add: give a customerEmail, items or an orderDate.");
      }
      const problem = duplicateProduct(items ?? []) ?? (orderDate ? orderDateProblem(orderDate) : null);
      if (problem) return toolError(`${problem} Nothing was added.`);

      let named = items;
      if (customerEmail || items) {
        try {
          named = await forTenant(
            ctx,
            async (db) => {
              if (customerEmail) await findCustomer(db, ctx.orgId, customerEmail);
              if (!items) return undefined;
              const found = await findProducts(db, ctx.orgId, items.map((i) => i.product));
              return items.map((i) => ({ product: found.get(i.product.toLowerCase())!.name, quantity: i.quantity }));
            },
            { readOnly: true },
          );
        } catch (err) {
          if (err instanceof OrderInputError) return toolError(`${err.message} Nothing was added.`);
          throw err;
        }
      }

      const result = await userState(ctx).addToDraft({ customerEmail: customerEmail ?? null, orderDate: orderDate ?? null, items: named ?? [] });
      switch (result.status) {
        case "added":
          return draftResult(result.draft, "Added. The draft order now:");
        case "submitting":
          return toolError(BUSY);
        case "unfinished":
          return toolError(UNFINISHED);
        case "other_customer":
          return toolError(
            `The draft is already for ${result.current}, so nothing was added. Ask the user: submit that draft first, or call clear_draft and start again for ${customerEmail}.`,
          );
        case "other_date":
          return toolError(
            `The draft is already dated ${result.current}, so nothing was added. To change the date, call clear_draft and add the details again.`,
          );
        case "too_many_lines":
          return toolError(`An order can have at most ${MAX_DRAFT_LINES} different products, so nothing was added. Submit this draft, then start another.`);
        case "quantity_too_big":
          return toolError(
            `The draft has ${result.current} of "${result.product}" and a line can have at most ${MAX_LINE_QUANTITY.toLocaleString("en-US")}, so nothing was added.`,
          );
      }
    }),
  );
}
