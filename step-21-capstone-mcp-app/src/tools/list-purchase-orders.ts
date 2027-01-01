import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { table } from "../inventory/format";
import { OrderSummary, readOrders, SHOW } from "../inventory/orders";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { guard } from "./errors";
import { NextCursor, paging, supplierId, UntrustedNote } from "./inputs";

const ListPurchaseOrdersOutput = z.object({
  untrusted_text: UntrustedNote,
  orders: z.array(OrderSummary),
  matching: z.number().int().describe("How many orders match, on all pages."),
  currency: z.string().nullable().describe("The currency of the totals. Null: the company has no settings yet, so don't assume one."),
  nextCursor: NextCursor,
});

/** Read-only: the company's purchase orders, newest first. */
export function registerListPurchaseOrders(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "list_purchase_orders",
    {
      title: "List purchase orders",
      description:
        "See the company's purchase orders, newest first: number, supplier, state, expected day and total. " +
        "Use it for 'what is on its way?' (show: open), 'what is late?' (show: late) and 'which drafts are waiting?' (show: draft). " +
        "For one order's products, use show_purchase_order.",
      inputSchema: z.strictObject({
        show: z.enum(SHOW).optional().describe("Optional. Only orders in this state. open is placed and not fully received; late is open and expected before today."),
        supplier_id: supplierId.optional().describe("Optional. Only orders from this supplier, by its ID from list_suppliers."),
        ...paging,
      }),
      outputSchema: ListPurchaseOrdersOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_purchase_orders", async ({ show, supplier_id, limit, cursor }) => {
      const page = await forTenant(ctx, (db) => readOrders(db, ctx.orgId, { show, supplierId: supplier_id }, limit, cursor), { readOnly: true });
      const text = [
        page.matching === 0
          ? "No purchase orders match this."
          : `${page.matching} purchase ${page.matching === 1 ? "order" : "orders"}. Showing ${page.orders.length}. Totals are in ${page.currency ?? "a currency that isn't set yet"}.\n\n${table(
              page.orders.map((o) => ({ order: o.order_number, state: o.state, late: o.late, supplier: o.supplier, expected_on: o.expected_on, lines: o.lines, total: o.total, lines_without_cost: o.lines_without_cost })),
            )}`,
        ...(page.nextCursor ? ["", `There are more: call list_purchase_orders again with the same filters and cursor "${page.nextCursor}".`] : []),
      ].join("\n");
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, ...page } };
    }),
  );
}
