import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { orderNumber } from "../inventory/common";
import { orderText } from "../inventory/format";
import { cancelOrder, readOrder } from "../inventory/orders";
import { requiresRole, type TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite, toolError } from "./errors";
import { orderNo } from "./inputs";
import { oneOrder, OrderOrQuestion } from "./show-purchase-order";

/** Managers only, and confirmed: a cancelled order can't be opened again. */
export function registerCancelPurchaseOrder(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description:
        "Cancel a draft, or what hasn't come yet of a placed order. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "It can't be undone. Goods that were received stay in the stock. It doesn't tell the supplier: the user has to phone them. " +
        "Only call this when the user has clearly asked to cancel this order.",
      inputSchema: z.strictObject({ order_number: orderNo, ...confirmationInput }),
      outputSchema: OrderOrQuestion,
      ...needsScope("purchasing:manage"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-card") } },
    },
    guardWrite(ctx, "cancel_purchase_order", "show_purchase_order", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const po = orderNumber(args.order_number);
      const now = await forTenant(ctx, (db) => readOrder(db, ctx.orgId, po), { readOnly: true });
      if (now.state !== "cancelled" && now.state !== "received") {
        const message = `Cancel this order. It can't be opened again${now.state === "partly_received" ? ", and what has come already stays in the stock" : ""}. The app doesn't tell the supplier.\n\n${orderText(now)}`;
        const stop = await confirmFirst(ctx, call, { tool: "cancel_purchase_order", args, message, word: args.order_number, questionIsAnswer: true });
        if (stop) return stop;
      }
      const { order, already } = await forTenant(ctx, (db) => cancelOrder(db, ctx.orgId, ctx.userId, po));
      return oneOrder(ctx, order, already ? "This order was cancelled before. Nothing was changed." : "Cancelled. The app doesn't tell the supplier, so remind the user to phone them if the order was placed.");
    }),
  );
}
