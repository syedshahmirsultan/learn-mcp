import type { Client } from "pg";
import { listOrders, type OrderRow } from "./orders";
import { monthsIn, trendUpTo, type Period, type Range } from "./periods";
import { salesSummary } from "./summary";
import { LINES, type Grouping } from "./totals";

/**
 * The numbers behind show_dashboard. The model chooses parts from these fixed
 * lists; every value comes from the database, read by the same query code as
 * get_sales_summary and list_orders, so the tools can't disagree.
 */
export const METRICS = {
  revenue: { title: "Revenue", format: "money" },
  orders: { title: "Orders", format: "count" },
  average_order: { title: "Average order", format: "money" },
  large_orders: { title: "Large orders", format: "count" },
  target_progress: { title: "Sales target", format: "percent" },
} as const;
export type Metric = keyof typeof METRICS;
export const METRIC_NAMES = Object.keys(METRICS) as [Metric, ...Metric[]];

export const ORDER_LISTS = ["orders", "large_orders"] as const;

export type PartRequest =
  | { kind: "kpi"; metric: Metric }
  | { kind: "chart"; by: Grouping; limit?: number; last_12_months?: boolean }
  | { kind: "table"; of: (typeof ORDER_LISTS)[number]; limit?: number };

interface Kpi {
  kind: "kpi";
  metric: Metric;
  title: string;
  format: "money" | "count" | "percent";
  /** null: it can't be worked out; `message` says why. A percent is a fraction: 0.62 is 62%. */
  value: number | null;
  previous: number | null;
  /** The change against `previous`, as a fraction, or null when that was 0 or there is none. */
  change: number | null;
  message: string | null;
}
interface ChartData extends Range {
  kind: "chart";
  by: Grouping;
  groups: number;
  rows: Record<string, string | number | null>[];
  message: string | null;
}
interface TableData {
  kind: "table";
  of: (typeof ORDER_LISTS)[number];
  orders: OrderRow[];
  matching: { orders: number; revenue: number };
  message: string | null;
}
export type DashboardPart = Kpi | ChartData | TableData;

/** What the company's settings say, or null for what isn't set. */
export interface Rules {
  largeFrom: number | null;
  monthlyTarget: number | null;
}

interface Figures {
  revenue: number;
  orders: number;
  average_order: number;
  large_orders: number;
}

// One row per order first, so that an order with five lines counts once. A
// NULL threshold ($4) counts no order as large.
const FIGURES_SQL = `
  WITH totals AS (
    SELECT o.order_id, sum(i.quantity * i.unit_price) AS total
    ${LINES}
    WHERE o.org_id = $1 AND o.order_date BETWEEN $2::date AND $3::date
    GROUP BY o.order_id
  )
  SELECT count(*)::int AS orders,
         coalesce(sum(total), 0)::float8 AS revenue,
         coalesce(round(avg(total), 2), 0)::float8 AS average_order,
         count(*) FILTER (WHERE total >= $4::numeric)::int AS large_orders
    FROM totals`;

const figures = async (db: Client, orgId: string, range: Range, rules: Rules): Promise<Figures> =>
  (await db.query<Figures>(FIGURES_SQL, [orgId, range.from, range.to, rules.largeFrom])).rows[0];

/** A trend longer than this can't be read. The latest months are kept. */
const MAX_MONTHS = 24;
const NO_THRESHOLD = "No large-order amount is set for this company.";

export interface Dashboard {
  /** Orders in the period, whatever the parts show. */
  orders: number;
  /** The newest order's date, or null when the company has none. */
  newestOrder: string | null;
  parts: DashboardPart[];
}

/** Reads every part. Call it inside ONE transaction, so that all of them see the same orders. */
export async function readDashboard(
  db: Client,
  orgId: string,
  period: Period,
  compared: Range | null,
  requests: readonly PartRequest[],
  rules: Rules,
): Promise<Dashboard> {
  const newest = await db.query<{ day: string | null }>("SELECT to_char(max(order_date), 'YYYY-MM-DD') AS day FROM orders WHERE org_id = $1", [orgId]);
  const now = await figures(db, orgId, period, rules);
  const before = compared && requests.some((r) => r.kind === "kpi") ? await figures(db, orgId, compared, rules) : null;

  const parts: DashboardPart[] = [];
  // One after the other: a transaction has one connection.
  for (const request of requests) {
    if (request.kind === "kpi") parts.push(kpi(request.metric, now, before, period, rules));
    else if (request.kind === "chart") parts.push(await chart(db, orgId, period, request));
    else parts.push(await table(db, orgId, period, request, rules));
  }
  return { orders: now.orders, newestOrder: newest.rows[0].day, parts };
}

function kpi(metric: Metric, now: Figures, before: Figures | null, period: Period, rules: Rules): Kpi {
  const base = { kind: "kpi" as const, metric, ...METRICS[metric], previous: null, change: null };
  if (metric === "target_progress") {
    // The target is for a calendar month, so half a month has none.
    if (rules.monthlyTarget === null) return { ...base, value: null, message: "No monthly sales target is set for this company." };
    if (period.months === null) return { ...base, value: null, message: "The target is per month, so it needs a period of whole months." };
    const target = rules.monthlyTarget * period.months;
    return { ...base, value: now.revenue / target, message: `${show(now.revenue)} of ${show(target)}` };
  }
  if (metric === "large_orders" && rules.largeFrom === null) return { ...base, value: null, message: NO_THRESHOLD };
  const value = now[metric];
  const previous = before ? before[metric] : null;
  const message = metric === "large_orders" ? `${show(rules.largeFrom!)} or more` : null;
  return { ...base, value, previous, change: previous ? (value - previous) / previous : null, message };
}

const show = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

async function chart(db: Client, orgId: string, period: Period, request: PartRequest & { kind: "chart" }): Promise<ChartData> {
  const { by } = request;
  if (by !== "month") {
    const { groups, rows } = await salesSummary(db, orgId, by, period.from, period.to, request.limit ?? 5);
    return { kind: "chart", by, from: period.from, to: period.to, groups, rows, message: rows.length ? null : "No sales in this period." };
  }
  const long = monthsIn(period).length > MAX_MONTHS;
  const range = request.last_12_months ? trendUpTo(period, 12) : long ? trendUpTo(period, MAX_MONTHS) : { from: period.from, to: period.to };
  const { rows } = await salesSummary(db, orgId, "month", range.from, range.to, MAX_MONTHS);
  // The query has no row for a month without orders. A trend must show it as
  // empty, or two months that aren't neighbours would look as if they were.
  const sold = new Map(rows.map((r) => [r.month, r]));
  const months = monthsIn(range);
  return {
    kind: "chart",
    by,
    ...range,
    groups: months.length,
    rows: rows.length ? months.map((month) => sold.get(month) ?? { month, orders: 0, revenue: 0 }) : [],
    message: rows.length ? null : "No sales in this period.",
  };
}

async function table(db: Client, orgId: string, period: Period, request: PartRequest & { kind: "table" }, rules: Rules): Promise<TableData> {
  const large = request.of === "large_orders";
  const base = { kind: "table" as const, of: request.of };
  if (large && rules.largeFrom === null) return { ...base, orders: [], matching: { orders: 0, revenue: 0 }, message: NO_THRESHOLD };
  const filters = { from: period.from, to: period.to, ...(large && { minTotal: rules.largeFrom! }) };
  const { orders, matching } = await listOrders(db, orgId, filters, request.limit ?? 10);
  return { ...base, orders, matching, message: orders.length ? null : large ? "No large orders in this period." : "No orders in this period." };
}
