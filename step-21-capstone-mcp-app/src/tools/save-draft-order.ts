import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { orderNumber } from "../inventory/common";
import { saveDraft } from "../inventory/orders";
import type { TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite } from "./errors";
import { costOf, day, eachOnce, lineOf, orderNo, productId, quantityOf, supplierId } from "./inputs";
import { oneOrder, OneOrderOutput } from "./show-purchase-order";

/**
 * Anyone in the company: a draft is only a note of what to buy. It changes no
 * stock and orders nothing. A manager sees all of it again, and confirms it,
 * before it is placed, so this tool asks for no confirmation of its own.
 */
export function registerSaveDraftOrder(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "save_draft_order",
    {
      title: "Save a draft order",
      description:
        "WRITE A DRAFT purchase order to one supplier, or rewrite a draft, when the supplier and every quantity are settled: 'make a draft for 12 sprays from Noor'. A draft orders nothing: a manager places it with place_purchase_order after the supplier has agreed. " +
        "Without order_number it makes a new draft each time. With order_number it replaces everything in that draft, so send all of its lines, not only the new ones. " +
        "Get the IDs from show_stock and list_suppliers. If the user hasn't said how much, don't guess: open_reorder_form suggests quantities for them to check. " +
        "In apps that show screens the user then sees the order as a card, so don't repeat its lines.",
      inputSchema: z.strictObject({
        order_number: orderNo.optional().describe("Only to rewrite a draft: its number, such as PO-1001. Leave out for a new one."),
        supplier_id: supplierId,
        expected_on: day("expected_on").optional().describe("Optional. The day the goods should come, YYYY-MM-DD. Left out, it is worked out from the supplier's usual number of days when the order is placed."),
        notes: lineOf("notes", 1, 500).optional().describe("Optional. Anything to remember about this order."),
        lines: z
          .array(
            z.strictObject({
              product_id: productId,
              quantity: quantityOf("quantity", 0.001).describe("How much to order, in the product's own unit, not in packs."),
              unit_cost: costOf("unit_cost").optional().describe("Optional. The cost of one unit in the company's currency. Left out, it is this supplier's saved cost, if there is one."),
            }),
          )
          .min(1, { error: "lines needs at least one product." })
          .max(50, { error: "lines can have at most 50 products. Make a second draft for the rest." })
          .refine(eachOnce, { error: "lines has the same product_id twice. Send each product once, with its total quantity." }),
      }),
      outputSchema: OneOrderOutput,
      ...needsScope("inventory:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-card") } },
    },
    guardWrite(ctx, "save_draft_order", "list_purchase_orders", async ({ order_number, ...draft }) => {
      const order = await forTenant(ctx, (db) => saveDraft(db, ctx.orgId, ctx.userId, { ...draft, po: order_number === undefined ? undefined : orderNumber(order_number) }));
      return oneOrder(ctx, order, `Saved as a draft. Nothing is ordered yet: when the supplier agrees, a manager places it with place_purchase_order.`);
    }),
  );
}
