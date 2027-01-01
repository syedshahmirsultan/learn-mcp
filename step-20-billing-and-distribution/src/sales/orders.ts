import type { Client } from "pg";
import { z } from "zod";

/**
 * The SQL and paging behind list_orders.
 *
 * PAGING WITH A CURSOR, NOT AN OFFSET. Orders are listed newest first, by
 * (order_date, order_id). A page ends at some order; the cursor remembers
 * that order's date and id, and the next page asks for orders that sort
 * after it: WHERE (order_date, order_id) < (cursor date, cursor id). Unlike
 * OFFSET 40, this doesn't skip or repeat rows when an order is added while
 * the user pages, and the (org_id, order_date) index finds the spot directly
 * instead of reading and throwing away 40 rows.
 *
 * The cursor is opaque to the model: base64url JSON that it passes back
 * unchanged. It also carries a fingerprint of the filters AND the company, so
 * a cursor from one search can't be used with different filters, and a
 * cursor made for one company is refused for another (book lesson 18.12,
 * rule 4). That refusal is a clear error, not a defence on its own: the page
 * query is always for the caller's company and row-level security holds
 * anyway, so even a forged cursor can only move within your own orders.
 */

export interface OrderFilters {
  /** One exact order number. */
  orderNo?: string;
  /** First day, YYYY-MM-DD, inclusive. */
  from?: string;
  /** Last day, YYYY-MM-DD, inclusive. */
  to?: string;
  /** Part of the customer's name or email, any case. */
  customer?: string;
  /** Part of a product name, any case: orders with at least one such line. */
  product?: string;
  /** Only orders worth at least this much. Used by show_dashboard for the company's large orders. */
  minTotal?: number;
}

export interface OrderRow {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  products: string;
  lines: number;
  units: number;
  total: number;
}

export interface OrderPage {
  orders: OrderRow[];
  /** Pass to the next call, or null when this was the last page. */
  nextCursor: string | null;
  /** How many orders match the filters in all, and their revenue (not just this page). */
  matching: { orders: number; revenue: number };
}

// ---- Cursor -----------------------------------------------------------------

const CursorData = z.object({
  // Version 2 adds the company to the fingerprint; version 1 cursors are refused.
  v: z.literal(2),
  /** order_date of the last order on the page, YYYY-MM-DD. */
  d: z.iso.date(),
  /** order_id of the last order on the page. */
  id: z.number().int().positive(),
  /** Fingerprint of the filters the page was made with. */
  f: z.string(),
});

export class BadCursorError extends Error {}

/** A short, stable fingerprint of the company and filters (not a security measure: it only catches a mixed-up cursor). */
function fingerprint(orgId: string, f: OrderFilters): string {
  const text = JSON.stringify([orgId, f.from ?? null, f.to ?? null, f.customer?.toLowerCase() ?? null, f.product?.toLowerCase() ?? null, ...(f.orderNo ? [f.orderNo] : []), ...(f.minTotal === undefined ? [] : [f.minTotal])]);
  let h = 0x811c9dc5; // FNV-1a
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function encodeCursor(orgId: string, d: string, id: number, filters: OrderFilters): string {
  return btoa(JSON.stringify({ v: 2, d, id, f: fingerprint(orgId, filters) }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(orgId: string, cursor: string, filters: OrderFilters): { d: string; id: number } {
  let data: z.infer<typeof CursorData>;
  try {
    data = CursorData.parse(JSON.parse(atob(cursor.replace(/-/g, "+").replace(/_/g, "/"))));
  } catch {
    throw new BadCursorError("not a cursor from list_orders");
  }
  if (data.f !== fingerprint(orgId, filters)) throw new BadCursorError("made with different filters, or for another company");
  return { d: data.d, id: data.id };
}

// ---- Query ------------------------------------------------------------------

/** Escapes % and _ so the user's text matches literally inside ILIKE '%...%'. */
const contains = (text: string | undefined) => (text ? `%${text.replace(/[\\%_]/g, "\\$&")}%` : null);

// One WHERE clause for both the page and the totals, so they always agree.
// $1 is the caller's company; $2 to $7 are the filters, each NULL when unused.
const MATCHES = `
      o.org_id = $1
  AND ($2::date IS NULL OR o.order_date >= $2::date)
  AND ($3::date IS NULL OR o.order_date <= $3::date)
  AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
  AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items fi
          JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
         WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id AND fp.name ILIKE $5))
  AND ($6::text IS NULL OR o.order_no = $6)
  AND ($7::numeric IS NULL OR $7 <= (
        SELECT sum(mi.quantity * mi.unit_price) FROM order_items mi
         WHERE mi.org_id = o.org_id AND mi.order_id = o.order_id))`;

const PAGE_SQL = `
  SELECT o.order_id, o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         cu.name AS customer, cu.city,
         t.products, t.lines, t.units, t.total
    FROM orders o
    JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    -- Each order's own lines, totalled. LATERAL runs this per order on the page only.
    JOIN LATERAL (
      SELECT string_agg(p.name, ', ' ORDER BY p.name) AS products,
             count(*)::int AS lines,
             sum(i.quantity)::int AS units,
             sum(i.quantity * i.unit_price)::float8 AS total
        FROM order_items i
        JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = o.org_id AND i.order_id = o.order_id
    ) t ON true
   WHERE ${MATCHES}
     AND ($8::date IS NULL OR (o.order_date, o.order_id) < ($8::date, $9::int))
   ORDER BY o.order_date DESC, o.order_id DESC
   LIMIT $10`;

const TOTALS_SQL = `
  -- Joined to the lines for revenue, so count distinct orders, not rows.
  SELECT count(DISTINCT o.order_id)::int AS orders,
         coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
    FROM orders o
    JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
   WHERE ${MATCHES}`;

/** A product list longer than this is cut, so one big order can't flood the page. */
const MAX_PRODUCTS_TEXT = 120;

export async function listOrders(
  db: Client,
  orgId: string,
  filters: OrderFilters,
  limit: number,
  cursor?: string,
): Promise<OrderPage> {
  const after = cursor ? decodeCursor(orgId, cursor, filters) : null;
  const params = [orgId, filters.from ?? null, filters.to ?? null, contains(filters.customer), contains(filters.product), filters.orderNo ?? null, filters.minTotal ?? null];

  // Ask for one more than the page holds: if it comes back, there is a next page.
  const page = await db.query<OrderRow & { order_id: number }>(PAGE_SQL, [
    ...params,
    after?.d ?? null,
    after?.id ?? null,
    limit + 1,
  ]);
  const totals = await db.query<{ orders: number; revenue: number }>(TOTALS_SQL, params);

  const more = page.rows.length > limit;
  const rows = page.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    orders: rows.map(({ order_id: _id, products, ...r }) => ({
      ...r,
      products: products.length > MAX_PRODUCTS_TEXT ? `${products.slice(0, MAX_PRODUCTS_TEXT - 1)}…` : products,
    })),
    nextCursor: more && last ? encodeCursor(orgId, last.order_date, page.rows[limit - 1].order_id, filters) : null,
    matching: totals.rows[0],
  };
}
