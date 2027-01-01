import type { Client } from "pg";
import { z } from "zod";
import { CURRENCY } from "./common";
import { OrderSummary, readOrders, SUMMARY } from "./orders";
import { readStock, STOCK, StockRow } from "./stock";

/** The KPI dashboard: the state of the stockroom NOW, and what left it lately. */

export const CARDS = ["stock_value", "low_items", "not_counted", "open_orders", "late_orders"] as const;
/** Everything a dashboard can hold. The model picks from this list, and the server fills in every figure. */
export const PARTS = [...CARDS, "most_used", "low_list", "count_list", "open_order_list"] as const;
export type DashboardPart = (typeof PARTS)[number];
/** What "how is the stockroom doing?" gets. */
export const OVERVIEW: DashboardPart[] = [...CARDS, "most_used"];
/** A count older than this no longer says much: the shop counts once a week. */
const COUNT_DAYS = 7;
const ROWS = 10;

export const Dashboard = z.object({
  currency: z.string().nullable().describe("Null: the company has no settings yet, so don't assume one."),
  days: z.number().int().describe("How many days back most_used looks. Everything else is as of now."),
  cards: z.array(
    z.object({
      name: z.enum(CARDS),
      title: z.string(),
      format: z.enum(["money", "count"]),
      value: z.number(),
      note: z.string().nullable().describe("What to know about the figure. Say it when you use the figure."),
    }),
  ),
  most_used: z
    .array(z.object({ product_id: z.number().int(), name: z.string(), size: z.string(), unit: z.string(), quantity: z.number() }))
    .nullable()
    .describe("What left the stock most: issued, damaged, or found missing at a count. Each in its own unit. Null: not asked for."),
  low_list: z.object({ products: z.array(StockRow), total: z.number().int() }).nullable().describe("Null: not asked for."),
  count_list: z
    .object({ products: z.array(StockRow), total: z.number().int() })
    .nullable()
    .describe("Products that nobody counted in 7 days, those closest to running out first. Null: not asked for."),
  open_order_list: z.object({ orders: z.array(OrderSummary), total: z.number().int() }).nullable().describe("Null: not asked for."),
});
export type Dashboard = z.infer<typeof Dashboard>;

/** Reads only the parts that are asked for. */
export async function readDashboard(db: Client, orgId: string, parts: readonly DashboardPart[], days: number): Promise<Dashboard> {
  const has = (part: DashboardPart) => parts.includes(part);
  // $2 and $3 are the stock query's filters: none here.
  const { rows: [now] } = await db.query<{
    currency: string | null; products: number; value: number; without_cost: number; low: number; not_counted: number; open: number; late: number;
  }>(
    `WITH stock AS (${STOCK}), orders AS (${SUMMARY})
     SELECT ${CURRENCY} AS currency, s.*, o.*
       FROM (SELECT count(*)::int AS products,
                    coalesce(round(sum(x.on_hand::numeric * sp.unit_cost), 2), 0)::float8 AS value,
                    (count(*) FILTER (WHERE sp.unit_cost IS NULL AND x.on_hand > 0))::int AS without_cost,
                    (count(*) FILTER (WHERE x.low))::int AS low,
                    (count(*) FILTER (WHERE x.last_counted IS NULL OR x.last_counted < now() - make_interval(days => $4)))::int AS not_counted
               FROM stock x
               LEFT JOIN supplier_products sp ON sp.org_id = $1 AND sp.product_id = x.product_id AND sp.preferred) s
      CROSS JOIN (SELECT (count(*) FILTER (WHERE state IN ('placed', 'partly_received')))::int AS open, (count(*) FILTER (WHERE late))::int AS late FROM orders) o`,
    [orgId, null, null, COUNT_DAYS],
  );
  const all = {
    stock_value: {
      title: "Stock value at cost", format: "money", value: now.value,
      note: now.without_cost ? `Without ${now.without_cost} ${now.without_cost === 1 ? "product" : "products"} whose cost isn't known` : null,
    },
    low_items: { title: "Low items", format: "count", value: now.low, note: `Of ${now.products} ${now.products === 1 ? "product" : "products"}` },
    not_counted: {
      title: `Not counted in ${COUNT_DAYS} days`, format: "count", value: now.not_counted,
      note: now.not_counted ? "Their stock figures may be out of date" : null,
    },
    open_orders: { title: "Open orders", format: "count", value: now.open, note: "Placed, and not fully received" },
    late_orders: { title: "Late orders", format: "count", value: now.late, note: "Open, and expected before today" },
  } as const;

  return {
    currency: now.currency,
    days,
    cards: CARDS.filter(has).map((name) => ({ name, ...all[name] })),
    most_used: has("most_used") ? await readMostUsed(db, orgId, days) : null,
    low_list: has("low_list") ? await readStock(db, orgId, { lowOnly: true }, ROWS).then((r) => ({ products: r.products, total: r.matching })) : null,
    count_list: has("count_list") ? await readToCount(db, orgId) : null,
    open_order_list: has("open_order_list") ? await readOrders(db, orgId, { show: "open" }, ROWS).then((r) => ({ orders: r.orders, total: r.matching })) : null,
  };
}

/** What to count next. By how much of the reorder point is left, because running out is what hurts; without one, the oldest count first. */
async function readToCount(db: Client, orgId: string) {
  const { rows } = await db.query<Omit<StockRow, "last_counted"> & { last_counted: Date | null; total: number }>(
    `WITH stock AS (${STOCK})
     SELECT *, (count(*) OVER ())::int AS total FROM stock
      WHERE last_counted IS NULL OR last_counted < now() - make_interval(days => $4)
      ORDER BY on_hand / nullif(reorder_point, 0) NULLS LAST, last_counted NULLS FIRST, lower(name), lower(size), product_id LIMIT ${ROWS}`,
    [orgId, null, null, COUNT_DAYS],
  );
  return { products: rows.map((r) => StockRow.parse({ ...r, last_counted: r.last_counted?.toISOString() ?? null })), total: rows[0]?.total ?? 0 };
}

/**
 * Products by how much left the stock. This shop doesn't record every sale, so
 * most of what it sold shows up as the difference a count found.
 */
async function readMostUsed(db: Client, orgId: string, days: number) {
  const { rows } = await db.query<NonNullable<Dashboard["most_used"]>[number]>(
    `SELECT p.product_id::float8 AS product_id, p.name, p.size, p.unit, (-sum(m.quantity))::float8 AS quantity
       FROM stock_movements m JOIN products p ON p.org_id = m.org_id AND p.product_id = m.product_id
      WHERE m.org_id = $1 AND m.quantity < 0 AND m.created_at >= now() - make_interval(days => $2)
      GROUP BY p.org_id, p.product_id
      ORDER BY sum(m.quantity), lower(p.name), p.product_id LIMIT 5`,
    [orgId, days],
  );
  return rows;
}
