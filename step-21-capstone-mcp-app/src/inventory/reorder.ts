import type { Client } from "pg";
import { z } from "zod";
import { CURRENCY, InventoryError, missing, noSuch, orderName } from "./common";
import { STOCK, StockRow } from "./stock";
import { findSupplier, Supplier } from "./suppliers";

/** What to order from ONE supplier: a suggestion for the reorder form. Nothing is saved. */

const MOST_PRODUCTS = 200;

export const Reorder = z.object({
  currency: z.string().nullable().describe("Null: the company has no settings yet, so don't assume one."),
  supplier: Supplier.pick({ supplier_id: true, name: true, phone: true, visit_day: true, lead_days: true }),
  suppliers: z
    .array(z.object({ supplier_id: z.number().int(), name: z.string(), low: z.number().int() }))
    .describe("The suppliers to choose from, with how many low products each is the preferred supplier of. One order goes to one supplier."),
  products: z
    .array(
      StockRow.pick({ product_id: true, name: true, size: true, unit: true, on_hand: true, on_order: true, reorder_point: true, last_counted: true, low: true }).extend({
        unit_cost: z.number().nullable().describe("What this supplier asks for one unit. Null: not known."),
        pack_size: z.number().int().describe("How many units are in one pack."),
        suggested: z.number().nullable().describe("Enough to reach twice the reorder point, counting what is on order, in full packs. Null: nothing is needed, or no reorder point is set."),
      }),
    )
    .describe("What can be put on this order: everything this supplier sells to the company, and what was asked for."),
  lines: z.array(z.object({ product_id: z.number().int(), quantity: z.number() })).describe("What the form starts with."),
  drafts: z.array(z.string()).describe("Draft orders to this supplier that are waiting already. Say so, so that the same goods aren't ordered twice."),
  without_supplier: z.number().int().describe("Low products that have no preferred supplier in use, so they are in nobody's suggestion."),
});
export type Reorder = z.infer<typeof Reorder>;

/** Up to twice the reorder point, so that it isn't low again at once. In full packs. */
export function suggest(p: { on_hand: number; on_order: number; reorder_point: number | null; pack_size: number }): number | null {
  if (!p.reorder_point) return null;
  const need = 2 * p.reorder_point - p.on_hand - p.on_order;
  // The small subtraction: 12.000000001 is 12, not 13.
  return need > 1e-6 ? Math.ceil(need / p.pack_size - 1e-9) * p.pack_size : null;
}

export async function readReorder(db: Client, orgId: string, ask: { supplier_id?: number; products?: { product_id: number; quantity?: number }[] }): Promise<Reorder> {
  const asked = ask.products ?? [];
  const ids = asked.map((p) => p.product_id);

  // $2 and $3 are the stock query's filters: none here.
  const { rows: [all] } = await db.query<{ currency: string | null; suppliers: Reorder["suppliers"]; without_supplier: number; asked_from: number | null; found: number[] }>(
    `WITH stock AS (${STOCK})
     SELECT ${CURRENCY} AS currency,
            (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.low DESC, lower(x.name)), '[]') FROM (
               SELECT s.supplier_id, s.name, (SELECT count(*) FROM stock k WHERE k.supplier_id = s.supplier_id AND k.low)::int AS low
                 FROM suppliers s WHERE s.org_id = $1 AND s.active) x) AS suppliers,
            (SELECT count(*)::int FROM stock k WHERE k.low AND NOT EXISTS (
               SELECT 1 FROM suppliers s WHERE s.org_id = $1 AND s.supplier_id = k.supplier_id AND s.active)) AS without_supplier,
            (SELECT k.supplier_id FROM stock k JOIN suppliers s ON s.org_id = $1 AND s.supplier_id = k.supplier_id AND s.active
              WHERE k.product_id = ANY($4::float8[]) ORDER BY array_position($4::float8[], k.product_id) LIMIT 1) AS asked_from,
            (SELECT coalesce(array_agg(product_id), '{}') FROM stock WHERE product_id = ANY($4::float8[])) AS found`,
    [orgId, null, null, ids],
  );
  const unknown = missing(ids, all.found);
  if (unknown.length) throw noSuch("product", unknown);

  const supplierId = ask.supplier_id ?? all.asked_from ?? all.suppliers[0]?.supplier_id;
  if (supplierId === undefined) throw new InventoryError("Your company has no supplier to order from yet. A manager can add one with save_supplier.");
  const supplier = await findSupplier(db, orgId, { supplier_id: supplierId });
  if (!supplier) throw noSuch("supplier", [supplierId]);
  if (!supplier.active) throw new InventoryError(`Supplier ${supplierId} isn't used any more. Choose another one from list_suppliers.`);

  const { rows } = await db.query<Omit<Reorder["products"][number], "last_counted" | "suggested"> & { last_counted: Date | null; supplier_id: number | null }>(
    `WITH stock AS (${STOCK})
     SELECT k.product_id, k.name, k.size, k.unit, k.on_hand, k.on_order, k.reorder_point, k.last_counted, k.low, k.supplier_id,
            sp.unit_cost::float8 AS unit_cost, coalesce(sp.pack_size, 1) AS pack_size
       FROM stock k LEFT JOIN supplier_products sp ON sp.org_id = $1 AND sp.product_id = k.product_id AND sp.supplier_id = $4::float8::bigint
      WHERE sp.supplier_id IS NOT NULL OR k.product_id = ANY($5::float8[])
      ORDER BY k.product_id = ANY($5::float8[]) DESC, k.low DESC, lower(k.name), lower(k.size) LIMIT ${MOST_PRODUCTS}`,
    [orgId, null, null, supplierId, ids],
  );
  const { rows: drafts } = await db.query<{ n: number }>(
    "SELECT po_number AS n FROM purchase_orders WHERE org_id = $1 AND supplier_id = $2::float8::bigint AND status = 'draft' ORDER BY po_number DESC LIMIT 5",
    [orgId, supplierId],
  );

  const products = rows.map(({ supplier_id: preferred, ...p }) => ({ ...p, last_counted: p.last_counted?.toISOString() ?? null, suggested: suggest(p), preferred }));
  const byId = new Map(products.map((p) => [p.product_id, p]));
  const lines = asked.length
    ? asked.map(({ product_id, quantity }) => ({ product_id, quantity: quantity ?? byId.get(product_id)!.suggested ?? byId.get(product_id)!.pack_size }))
    : products.filter((p) => p.low && p.preferred === supplierId && p.suggested !== null).slice(0, 50).map((p) => ({ product_id: p.product_id, quantity: p.suggested! }));

  return Reorder.parse({ currency: all.currency, supplier, suppliers: all.suppliers, products, lines, drafts: drafts.map((d) => orderName(d.n)), without_supplier: all.without_supplier });
}
