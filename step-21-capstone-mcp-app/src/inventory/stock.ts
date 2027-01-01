import type { Client } from "pg";
import { z } from "zod";
import { fromCursor, InventoryError, missing, noSuch, orderName, toCursor } from "./common";

/** What is on hand: always the sum of stock_movements, never a saved number (migration 0008). */

export const StockRow = z.object({
  product_id: z.number().int(),
  name: z.string(),
  size: z.string().describe("Empty when the product comes in one size."),
  category: z.string().nullable(),
  unit: z.string().describe("What one of it is, such as piece or kg."),
  on_hand: z.number().describe("The stock by the app's records: every recorded change added up. Sales that nobody recorded aren't in it."),
  last_counted: z.string().nullable().describe("When somebody last counted it (ISO 8601, UTC). Null: never counted, so on_hand may be far off."),
  on_order: z.number().describe("Ordered from a supplier and not received yet."),
  reorder_point: z.number().nullable().describe("At or below this it is low. Null: not set."),
  low: z.boolean().describe("True when on_hand is at or below reorder_point."),
  supplier_id: z.number().int().nullable().describe("The preferred supplier."),
  supplier: z.string().nullable(),
});
export type StockRow = z.infer<typeof StockRow>;

export interface StockFilter {
  search?: string;
  category?: string;
  lowOnly?: boolean;
}

// $1 company, $2 search, $3 category. strpos, not LIKE: a "%" that somebody types is just a "%".
export const STOCK = `
  SELECT p.product_id::float8 AS product_id, p.name, p.size, c.name AS category, p.unit,
         h.on_hand::float8 AS on_hand, h.last_counted, w.on_order::float8 AS on_order,
         p.reorder_point::float8 AS reorder_point,
         coalesce(h.on_hand <= p.reorder_point, false) AS low,
         s.supplier_id::float8 AS supplier_id, s.name AS supplier
    FROM products p
    LEFT JOIN categories c         ON c.org_id = p.org_id AND c.category_id = p.category_id
    LEFT JOIN supplier_products sp ON sp.org_id = p.org_id AND sp.product_id = p.product_id AND sp.preferred
    LEFT JOIN suppliers s          ON s.org_id = sp.org_id AND s.supplier_id = sp.supplier_id
   CROSS JOIN LATERAL (
         SELECT coalesce(sum(m.quantity), 0) AS on_hand, max(m.created_at) FILTER (WHERE m.reason = 'count') AS last_counted
           FROM stock_movements m WHERE m.org_id = p.org_id AND m.product_id = p.product_id) h
   CROSS JOIN LATERAL (
         SELECT coalesce(sum(greatest(l.quantity - r.received, 0)), 0) AS on_order
           FROM purchase_order_lines l
           JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_number = l.po_number AND o.status = 'placed'
          CROSS JOIN LATERAL (
                SELECT coalesce(sum(m.quantity), 0) AS received FROM stock_movements m
                 WHERE m.org_id = l.org_id AND m.po_number = l.po_number AND m.product_id = l.product_id) r
          WHERE l.org_id = p.org_id AND l.product_id = p.product_id) w
   WHERE p.org_id = $1 AND p.active
     AND ($2::text IS NULL OR strpos(lower(p.name || ' ' || p.size || ' ' || coalesce(p.code, '') || ' ' || coalesce(c.name, '')), lower($2)) > 0)
     AND ($3::text IS NULL OR lower(c.name) = lower($3))`;

const StockPlace = z.tuple([z.string(), z.string(), z.number()]);

/** One page of products by name, and how many match and are low in all. */
export async function readStock(db: Client, orgId: string, filter: StockFilter, limit: number, cursor?: string) {
  const after = fromCursor(cursor, StockPlace);
  const params = [orgId, filter.search ?? null, filter.category ?? null];
  const only = filter.lowOnly ? "WHERE low" : "";
  const { rows: [counts] } = await db.query<{ matching: number; low: number }>(
    `WITH stock AS (${STOCK}) SELECT count(*)::int AS matching, (count(*) FILTER (WHERE low))::int AS low FROM stock ${only}`,
    params,
  );
  const { rows } = await db.query<Omit<StockRow, "last_counted"> & { last_counted: Date | null }>(
    `WITH stock AS (${STOCK})
     SELECT * FROM (SELECT * FROM stock ${only}) s
      WHERE $4::text IS NULL OR (lower(name), lower(size), product_id) > ($4, $5, $6::float8)
      ORDER BY lower(name), lower(size), product_id LIMIT $7`,
    [...params, after?.[0] ?? null, after?.[1] ?? null, after?.[2] ?? null, limit + 1],
  );
  const products = rows.slice(0, limit).map((r) => StockRow.parse({ ...r, last_counted: r.last_counted?.toISOString() ?? null }));
  const last = products.at(-1);
  // Lower-cased by Postgres, as the ORDER BY is: JavaScript's rules differ for some letters.
  const place = rows.length > limit && last ? (await db.query<{ n: string; s: string }>("SELECT lower($1::text) AS n, lower($2::text) AS s", [last.name, last.size])).rows[0] : null;
  return { products, matching: counts.matching, low: counts.low, nextCursor: place ? toCursor([place.n, place.s, last!.product_id]) : null };
}

export const MOVEMENT_KINDS = ["received", "issued", "damaged"] as const;
export const REASONS = [...MOVEMENT_KINDS, "count"] as const;

export interface Movement {
  movement_id: number;
  at: string;
  quantity: number;
  reason: (typeof REASONS)[number];
  note: string | null;
  order_number: string | null;
  /** User ID. The tool turns it into a name. */
  userId: string;
}

/** One product's history, newest first. */
export async function readMovements(db: Client, orgId: string, productId: number, limit: number, cursor?: string) {
  const before = fromCursor(cursor, z.tuple([z.number()]))?.[0] ?? null;
  const { rows: [product] } = await db.query<{ name: string; size: string; unit: string; on_hand: number }>(
    `SELECT name, size, unit,
            (SELECT coalesce(sum(quantity), 0)::float8 FROM stock_movements m WHERE m.org_id = $1 AND m.product_id = p.product_id) AS on_hand
       FROM products p WHERE p.org_id = $1 AND p.product_id = $2`,
    [orgId, productId],
  );
  if (!product) throw noSuch("product", [productId]);
  const { rows } = await db.query<{ id: number; created_at: Date; quantity: number; reason: Movement["reason"]; note: string | null; po_number: number | null; created_by: string }>(
    `SELECT movement_id::float8 AS id, created_at, quantity::float8 AS quantity, reason, note, po_number, created_by
       FROM stock_movements
      WHERE org_id = $1 AND product_id = $2 AND ($3::bigint IS NULL OR movement_id < $3::bigint)
      ORDER BY movement_id DESC LIMIT $4`,
    [orgId, productId, before, limit + 1],
  );
  const movements = rows.slice(0, limit).map(
    (r): Movement => ({
      movement_id: r.id,
      at: r.created_at.toISOString(),
      quantity: r.quantity,
      reason: r.reason,
      note: r.note,
      order_number: r.po_number === null ? null : orderName(r.po_number),
      userId: r.created_by,
    }),
  );
  return { product, movements, nextCursor: rows.length > limit ? toCursor([movements.at(-1)!.movement_id]) : null };
}

export interface Level {
  product_id: number;
  name: string;
  size: string;
  unit: string;
  on_hand: number;
}

/**
 * Locks these products and reads what is on hand. Everybody who changes a
 * product's stock comes through here, so the second of two people waits for the
 * first and then sees their change. Always in the order of the IDs, so that
 * two calls can't each wait for the other.
 */
export async function lockLevels(db: Client, orgId: string, ids: number[]): Promise<Map<number, Level>> {
  const wanted = [...new Set(ids)];
  const locked = await db.query<{ id: number }>(
    "SELECT product_id::float8 AS id FROM products WHERE org_id = $1 AND product_id = ANY($2::bigint[]) ORDER BY product_id FOR UPDATE",
    [orgId, wanted],
  );
  const gone = missing(wanted, locked.rows.map((r) => r.id));
  if (gone.length) throw noSuch("product", gone);
  // A second statement on purpose: it sees what was saved while we waited for the locks.
  const { rows } = await db.query<Level>(
    `SELECT p.product_id::float8 AS product_id, p.name, p.size, p.unit,
            (SELECT coalesce(sum(m.quantity), 0)::float8 FROM stock_movements m WHERE m.org_id = $1 AND m.product_id = p.product_id) AS on_hand
       FROM products p WHERE p.org_id = $1 AND p.product_id = ANY($2::bigint[])`,
    [orgId, wanted],
  );
  return new Map(rows.map((r) => [r.product_id, r]));
}

export interface NewMovement {
  product_id: number;
  quantity: number;
  reason: Movement["reason"];
  note?: string;
  po_number?: number;
}

/** The only INSERT into stock_movements. Call lockLevels for the products first. */
export async function addMovements(db: Client, orgId: string, userId: string, movements: NewMovement[]): Promise<void> {
  await db.query(
    `INSERT INTO stock_movements (org_id, product_id, quantity, reason, note, po_number, created_by)
     SELECT $1, x.product_id, x.quantity, x.reason, x.note, x.po_number, $2
       FROM jsonb_to_recordset($3::jsonb) AS x(product_id bigint, quantity numeric, reason text, note text, po_number integer)`,
    [orgId, userId, JSON.stringify(movements)],
  );
}

/** Three decimals, as the column has, so that 0.1 + 0.2 is 0.3. */
export const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/** Stock that came in, went out or was spoiled. `quantity` is always positive; the kind gives the sign. */
export async function recordMovement(
  db: Client,
  orgId: string,
  userId: string,
  { product_id, kind, quantity, note }: { product_id: number; kind: (typeof MOVEMENT_KINDS)[number]; quantity: number; note?: string },
) {
  const level = (await lockLevels(db, orgId, [product_id])).get(product_id)!;
  const signed = kind === "received" ? quantity : -quantity;
  const after = round3(level.on_hand + signed);
  if (after < 0) {
    throw new InventoryError(
      `Only ${level.on_hand} on hand by the app's records, so ${quantity} can't go out. Nothing was changed. If there is more on the shelf, the record is out of date: ask the user to count it and save that with record_stock_counts first.`,
    );
  }
  await addMovements(db, orgId, userId, [{ product_id, quantity: signed, reason: kind, note }]);
  return { ...level, before: level.on_hand, on_hand: after };
}

/** What people counted. Each difference is added as a movement, and a difference of 0 as well: it says when somebody looked. */
export async function recordCounts(db: Client, orgId: string, userId: string, counts: { product_id: number; counted: number }[], note?: string) {
  const levels = await lockLevels(db, orgId, counts.map((c) => c.product_id));
  const results = counts.map(({ product_id, counted }) => {
    const level = levels.get(product_id)!;
    return { ...level, before: level.on_hand, on_hand: counted, difference: round3(counted - level.on_hand) };
  });
  await addMovements(db, orgId, userId, results.map((r) => ({ product_id: r.product_id, quantity: r.difference, reason: "count" as const, note })));
  return results;
}
