import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationOutput } from "../confirm";
import { forTenant } from "../db/tenant";
import { orderNumber } from "../inventory/common";
import { orderText } from "../inventory/format";
import { Order, readOrder } from "../inventory/orders";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";
import { guard } from "./errors";
import { orderNo, UntrustedNote } from "./inputs";

/** What every tool about one order answers with. */
const ACTIONS = ["receive", "place", "cancel"] as const;
export const OneOrderOutput = z.object({
  untrusted_text: UntrustedNote,
  order: Order,
  actions: z.array(z.enum(ACTIONS)).describe("What this user's role and the order's state allow now. Only for showing: each tool checks again."),
});
/** For the two tools that ask first: the question is an answer as well, because some apps give a screen no errors (src/confirm). */
export const OrderOrQuestion = OneOrderOutput.partial().extend(confirmationOutput);

const actionsFor = ({ role }: TenantContext, { state }: Order): (typeof ACTIONS)[number][] => {
  const manager = role === "manager";
  if (state === "draft") return manager ? ["place", "cancel"] : [];
  if (state === "placed" || state === "partly_received") return manager ? ["receive", "cancel"] : ["receive"];
  return [];
};

/** The answer itself: what happened, then the order as it is now. */
export const oneOrder = (ctx: TenantContext, order: Order, said = "") => ({
  content: [{ type: "text" as const, text: marked(said ? `${said}\n\n${orderText(order)}` : orderText(order)) }],
  structuredContent: { untrusted_text: UNTRUSTED, order, actions: actionsFor(ctx, order) },
});

/** Read-only: one order with its lines. */
export function registerShowPurchaseOrder(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_purchase_order",
    {
      title: "Show a purchase order",
      description:
        "SEE ONE PURCHASE ORDER as a card: its products, quantities, costs and total, the supplier's phone number, what has come and what is still missing, with buttons for what this user may do next. " +
        "Pick this when the question is about one order: 'where is PO-1042?', 'what is still missing from it?', and when a delivery arrives and the user wants to check it against the order. " +
        "Not for several orders, or when the number isn't known (use list_purchase_orders first). " +
        "In apps that show screens the user sees the card: answer in a sentence, and don't repeat the lines.",
      inputSchema: z.strictObject({ order_number: orderNo }),
      outputSchema: OneOrderOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("order-card") } },
    },
    guard("show_purchase_order", async ({ order_number }) => oneOrder(ctx, await forTenant(ctx, (db) => readOrder(db, ctx.orgId, orderNumber(order_number)), { readOnly: true }))),
  );
}
