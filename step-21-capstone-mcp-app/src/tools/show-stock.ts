import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { forTenant } from "../db/tenant";
import { table } from "../inventory/format";
import { readStock, StockRow } from "../inventory/stock";
import type { TenantContext } from "../tenant";
import { marked, UNTRUSTED } from "../untrusted";
import { widgetUri } from "../widgets/resources";
import { guard } from "./errors";
import { lineOf, NextCursor, paging, UntrustedNote } from "./inputs";

const ShowStockOutput = z.object({
  untrusted_text: UntrustedNote,
  products: z.array(StockRow),
  matching: z.number().int().describe("How many products match the filters, on all pages."),
  low: z.number().int().describe("How many of those are low."),
  nextCursor: NextCursor,
});

/** Read-only: the products, each with what is on hand and when it was last counted. */
export function registerShowStock(server: McpServer, ctx: TenantContext): void {
  registerAppTool(
    server,
    "show_stock",
    {
      title: "Show stock",
      description:
        "SEE WHICH PRODUCTS THERE ARE AND HOW MUCH OF EACH: a table with what is on hand, when it was last counted, what is on order, the reorder point and the preferred supplier. " +
        "Pick this to look products up: 'what are we low on?' (low_only), 'how much tea do we have?' (search), 'show me everything in Household' (category), and to find a product_id for any other tool. " +
        "The shop doesn't record every sale, so a figure is only as good as its last count: when last_counted is old or null, say so, and offer to record a new count with record_stock_counts. " +
        "If a search finds nothing, try another word for the same thing before saying that the company doesn't have it. " +
        "Not for buying (use open_reorder_form), for totals such as the value of the stock (use show_dashboard), or for why one figure is what it is (use list_stock_movements). " +
        "In apps that show screens the user sees the table: answer the question in a sentence, and don't repeat the rows.",
      inputSchema: z.strictObject({
        search: lineOf("search", 1, 80).optional().describe("Optional. Part of a product's name, size, code or category, in any case, such as 'soap'."),
        category: lineOf("category", 1, 60).optional().describe("Optional. Only this category, such as Household."),
        low_only: z.boolean().default(false).describe("True: only products at or below their reorder point."),
        ...paging,
      }),
      outputSchema: ShowStockOutput,
      ...needsScope("inventory:read"),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: widgetUri("stock-table") } },
    },
    guard("show_stock", async ({ search, category, low_only, limit, cursor }) => {
      const page = await forTenant(ctx, (db) => readStock(db, ctx.orgId, { search, category, lowOnly: low_only }, limit, cursor), { readOnly: true });
      const { products, matching, low, nextCursor } = page;
      const filtered = search !== undefined || category !== undefined || low_only;
      const lines = [
        matching === 0
          ? filtered
            ? "No product matches this."
            : "Your company has no products yet. A manager can add them with save_products."
          : `${matching} ${matching === 1 ? "product" : "products"}, ${low} low. Showing ${products.length}.`,
      ];
      if (products.length) {
        lines.push("", table(products.map((p) => ({ product_id: p.product_id, product: p.name, size: p.size, on_hand: p.on_hand, unit: p.unit, last_counted: p.last_counted?.slice(0, 10) ?? "never", on_order: p.on_order, reorder_point: p.reorder_point, low: p.low, supplier: p.supplier }))));
      }
      if (nextCursor) lines.push("", `There are more: call show_stock again with the same filters and cursor "${nextCursor}".`);
      return { content: [{ type: "text" as const, text: marked(lines.join("\n")) }], structuredContent: { untrusted_text: UNTRUSTED, ...page } };
    }),
  );
}
