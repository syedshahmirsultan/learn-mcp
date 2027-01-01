import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { productName, table } from "../inventory/format";
import { readReorder, Reorder } from "../inventory/reorder";
import type { TenantContext } from "../tenant";
import { marked, oneLine, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";
import { guard } from "./errors";
import { eachOnce, productId, quantityOf, supplierId, UntrustedNote } from "./inputs";

/** Read-only: fills the reorder form with a suggestion for one supplier. Only the form's own button saves, as a draft. */
export function registerOpenReorderForm(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "open_reorder_form",
    {
      title: "Open the reorder form",
      description:
        "HELP THE USER DECIDE WHAT TO BUY: opens a form for one supplier, filled with suggested quantities, costs and the phone number, which the user can change and save as a draft order. " +
        "Pick this when the user wants to order, restock or buy and hasn't settled every quantity: 'order more printer paper', 'we need soap again', 'what should I buy from Noor this week?', 'reorder what is low'. " +
        "Call it without arguments to get what is low from the supplier with the most low products. Send supplier_id if the user named a supplier, and products if they named any, with the IDs from list_suppliers and show_stock. " +
        "It saves nothing and orders nothing. " +
        "Not for only LOOKING at what is low (use show_stock). When the user has given the supplier and every quantity, save_draft_order does it without a form. " +
        "In apps that show screens the user fills in the form and saves it there, so don't save the same order yourself. Without one, show the suggestion and use save_draft_order after the user agrees.",
      inputSchema: z.strictObject({
        supplier_id: supplierId.optional().describe("Optional. The supplier to order from, from list_suppliers. Left out: the one who sells the first product asked for, or the one with the most low products."),
        products: z
          .array(z.strictObject({ product_id: productId, quantity: quantityOf("quantity", 0.001).optional().describe("Only if the user said how much, in the product's own unit. Left out: the suggested quantity.") }))
          .min(1, { error: "products needs at least one product. Leave it out to get what is low." })
          .max(50, { error: "products can have at most 50 products." })
          .refine(eachOnce, { error: "products has the same product_id twice. Send each product once." })
          .optional()
          .describe("Optional. The products the user asked for. Left out: what is low."),
      }),
      outputSchema: Reorder.extend({ untrusted_text: UntrustedNote }),
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("reorder-form") } },
    },
    guard("open_reorder_form", async (ask) => {
      const r = await forTenant(ctx, (db) => readReorder(db, ctx.orgId, ask), { readOnly: true });
      return { content: [{ type: "text" as const, text: marked(asText(r)) }], structuredContent: { untrusted_text: UNTRUSTED, ...r } };
    }),
  );
}

/** The suggestion in words, for the model and for apps without screens. */
function asText({ supplier, suppliers, products, lines, drafts, currency, without_supplier }: Reorder): string {
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const others = suppliers.filter((s) => s.supplier_id !== supplier.supplier_id && s.low > 0);
  return [
    `Reorder form for ${oneLine(supplier.name)} (supplier_id ${supplier.supplier_id})${supplier.phone ? `, phone ${oneLine(supplier.phone, 40)}` : ""}. Nothing is saved yet.`,
    lines.length
      ? table(lines.map((l) => {
          const p = byId.get(l.product_id)!;
          return { product_id: p.product_id, product: productName(p), on_hand: p.on_hand, on_order: p.on_order, reorder_point: p.reorder_point, last_counted: p.last_counted?.slice(0, 10) ?? "never", quantity: l.quantity, unit: p.unit, unit_cost: p.unit_cost };
        }))
      : "Nothing from this supplier needs ordering.",
    lines.length ? `Suggested quantities reach twice the reorder point, in full packs. Costs are in ${currency ?? "a currency that isn't set yet"}.` : "",
    drafts.length ? `There is already a draft order to this supplier: ${drafts.join(", ")}. Check it before saving another.` : "",
    others.length ? `Low products from other suppliers:\n${table(others.map((s) => ({ supplier_id: s.supplier_id, supplier: s.name, low: s.low })))}` : "",
    without_supplier ? `${without_supplier} low ${without_supplier === 1 ? "product has" : "products have"} no supplier yet. A manager can add one with save_products.` : "",
  ].filter(Boolean).join("\n\n");
}
