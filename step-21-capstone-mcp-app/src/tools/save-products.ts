import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { forTenant } from "../db/tenant";
import { productName, table } from "../inventory/format";
import { planProducts, saveProducts } from "../inventory/products";
import { requiresRole, type TenantContext } from "../tenant";
import { marked, oneLine, UNTRUSTED } from "../untrusted";
import { guardWrite, toolError } from "./errors";
import { costOf, lineOf, productId, quantityOf, supplierId, UntrustedNote } from "./inputs";

const SaveProductsOutput = z.object({
  untrusted_text: UntrustedNote,
  products: z.array(z.object({ product_id: z.number().int(), name: z.string(), size: z.string(), result: z.enum(["added", "changed", "unchanged"]) })),
});

const Line = z
  .strictObject({
    product_id: productId.optional().describe("The product to change, from show_stock. Leave out to add one."),
    name: lineOf("name", 1, 120).optional().describe("Needed for a new product. Without the size."),
    size: lineOf("size", 0, 40).optional().describe("Optional. Such as 200 ml or 1 kg. Two sizes are two products."),
    category: lineOf("category", 1, 60).optional().describe("Optional. Such as Household. A new one is made when needed."),
    unit: lineOf("unit", 1, 20).optional().describe("Needed for a new product. What one of it is: piece, packet, bottle, kg."),
    reorder_point: quantityOf("reorder_point", 0).optional().describe("Optional. At or below this it counts as low."),
    code: lineOf("code", 1, 40).optional().describe("Optional. The company's own code, if it uses codes."),
    active: z.boolean().optional().describe("Optional. false when the company doesn't sell it any more."),
    supplier_id: supplierId.optional().describe("Optional. Who sells it to the company, from list_suppliers. The first one becomes the preferred supplier."),
    unit_cost: costOf("unit_cost").optional().describe("Optional, with supplier_id. What this supplier asks for one unit, in the company's currency."),
    pack_size: z.number({ error: "pack_size must be a whole number." }).int({ error: "pack_size must be a whole number." }).min(1, { error: "pack_size must be at least 1." }).max(100_000, { error: "pack_size can be at most 100,000." }).optional().describe("Optional, with supplier_id. How many units are in one pack."),
    make_preferred: z.boolean().optional().describe("Optional, with supplier_id. true makes this the preferred supplier instead of the present one."),
  })
  .refine((l) => l.supplier_id !== undefined || (l.unit_cost === undefined && l.pack_size === undefined && l.make_preferred === undefined), { error: "unit_cost, pack_size and make_preferred are about one supplier, so they need supplier_id." });

/** Managers only. New products are added at once; overwriting saved ones is confirmed first. All lines are saved, or none. */
export function registerSaveProducts(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "save_products",
    {
      title: "Save products",
      description:
        "Add products, or change them, up to 50 at once, so a page of a paper register goes in with one call. Only managers of the company may do this; for anyone else it returns a 403 Forbidden error. " +
        "To add one, send its name and unit and whatever else the user told you. To change one, send its product_id (from show_stock) and only the fields that change. " +
        "A name and size that are saved already change that product instead of adding a second. " +
        "This doesn't set the stock: after adding products, save what is on the shelf with record_stock_counts.",
      inputSchema: z.strictObject({
        products: z.array(Line).min(1, { error: "products needs at least one product." }).max(50, { error: "products can have at most 50. Send the rest in another call." }),
        ...confirmationInput,
      }),
      outputSchema: SaveProductsOutput,
      ...needsScope("purchasing:manage"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "save_products", "show_stock", async (args, call) => {
      const forbidden = requiresRole(ctx, "manager");
      if (forbidden) return toolError(forbidden);
      const plan = await forTenant(ctx, (db) => planProducts(db, ctx.orgId, args.products), { readOnly: true });
      const overwritten = plan.filter((p) => p.overwrites.length > 0);
      if (overwritten.length > 0) {
        const added = plan.filter((p) => !p.existing).length;
        const message = [
          `Change ${overwritten.length} saved ${overwritten.length === 1 ? "product" : "products"}${added ? ` and add ${added} new` : ""}:`,
          ...overwritten.map((p) => `- ${productName(p.existing!)}: ${p.overwrites.map((o) => `${o.what} ${oneLine(o.from, 120)} becomes ${oneLine(o.to, 120)}`).join("; ")}`),
        ].join("\n");
        const stop = await confirmFirst(ctx, call, { tool: "save_products", args, message, word: "change" });
        if (stop) return stop;
      }
      const products = await forTenant(ctx, (db) => saveProducts(db, ctx.orgId, args.products));
      const count = (r: string) => products.filter((p) => p.result === r).length;
      const text = `${count("added")} added, ${count("changed")} changed, ${count("unchanged")} unchanged.\n\n${table(products)}`;
      return { content: [{ type: "text" as const, text: marked(text) }], structuredContent: { untrusted_text: UNTRUSTED, products } };
    }),
  );
}
