import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { orderNumber } from "../inventory/common";
import { orderText } from "../inventory/format";
import { placeOrder, readOrder } from "../inventory/orders";
import { requiresRole, type TenantContext } from "../tenant";
import { widgetUri } from "../widgets/resources";
import { guardWrite, toolError } from "./errors";
import { orderNo } from "./inputs";
import { oneOrder, OrderOrQuestion } from "./show-purchase-order";

/** Managers only, and confirmed: it commits the company to buying. It only RECORDS the agreement; nobody is contacted. */
export function registerPlacePurchaseOrder(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "place_purchase_order",
    {
      title: "Place a purchase order",
      description:
        "Record that the supplier has AGREED to a draft order, so its goods are on their way. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "It doesn't contact the supplier: the user phones them, and the number is in the order. After this the order can't be edited, only received or cancelled. " +
        "Only call this when the user says that the order is agreed.",
      inputSchema: z.strictObject({ order_number: orderNo, ...confirmationInput }),
      outputSchema: OrderOrQuestion,
      ...needsScope("purchasing:manage"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-card") } },
    },
    guardWrite(ctx, "place_purchase_order", "show_purchase_order", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const po = orderNumber(args.order_number);
      const draft = await forTenant(ctx, (db) => readOrder(db, ctx.orgId, po), { readOnly: true });
      // Anything but a draft is either placed already or refused below, without a question.
      if (draft.state === "draft") {
        const message = `Place this order, as agreed with the supplier. It can't be edited afterwards.\n\n${orderText(draft)}`;
        const stop = await confirmFirst(ctx, call, { tool: "place_purchase_order", args, message, word: args.order_number, questionIsAnswer: true });
        if (stop) return stop;
      }
      const { order, already } = await forTenant(ctx, (db) => placeOrder(db, ctx.orgId, ctx.userId, po));
      return oneOrder(ctx, order, already ? "This order was placed before. Nothing was changed." : "Placed. The app doesn't contact the supplier.");
    }),
  );
}
