import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { orderNumber } from "../inventory/common";
import { receiveDelivery } from "../inventory/orders";
import type { TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite } from "./errors";
import { eachOnce, lineOf, orderNo, productId, quantityOf } from "./inputs";
import { oneOrder, OneOrderOutput } from "./show-purchase-order";

/** Anyone in the company: the helper takes the goods. Never more than is still to come, so a delivery can't be recorded twice over. */
export function registerReceiveDelivery(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "receive_delivery",
    {
      title: "Receive a delivery",
      description:
        "Record goods that CAME for a placed purchase order, and add them to the stock. " +
        "If everything still missing came, leave lines out. If only a part came, send what came, and the rest stays open. " +
        "Ask the user which it was when they didn't say, or show them the order with show_purchase_order, where they can fill in what came. For goods without an order, use record_stock_movement with kind received.",
      inputSchema: z.strictObject({
        order_number: orderNo,
        lines: z
          .array(z.strictObject({ product_id: productId, quantity: quantityOf("quantity", 0.001).describe("How much came, in the product's own unit.") }))
          .min(1, { error: "lines needs at least one product. Leave lines out when everything came." })
          .max(50, { error: "lines can have at most 50 products." })
          .refine(eachOnce, { error: "lines has the same product_id twice. Send each product once, with its total." })
          .optional()
          .describe("Optional. What came, when it wasn't everything. Left out: everything that was still missing."),
        note: lineOf("note", 1, 200).optional().describe("Optional. A note about this delivery."),
      }),
      outputSchema: OneOrderOutput,
      ...needsScope("inventory:write"),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-card") } },
    },
    guardWrite(ctx, "receive_delivery", "show_purchase_order", async ({ order_number, lines, note }) => {
      const { order, received } = await forTenant(ctx, (db) => receiveDelivery(db, ctx.orgId, ctx.userId, orderNumber(order_number), lines, note));
      return oneOrder(ctx, order, `Received ${received.length} ${received.length === 1 ? "product" : "products"}, and added to the stock. ${order.state === "received" ? "The order is complete." : "Some of it is still to come."}`);
    }),
  );
}
