import type { Client } from "pg";
import { LINES, totalsSql, type Grouping } from "./totals";

/** The SQL behind get_sales_summary. $1 is the caller's company. */

// The date range in SQL: $2 and $3, each NULL when not given. It compares the
// date column directly, so the (org_id, order_date) index works.
const IN_RANGE = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";

const TOTAL_SQL = `
  SELECT count(DISTINCT o.order_id)::int AS orders,
         coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS revenue
  ${LINES}
  WHERE o.org_id = $1 AND ${IN_RANGE}`;

export interface SalesSummary {
  total: { orders: number; revenue: number };
  /** How many months, products or customers have sales in the range, before the limit. */
  groups: number;
  rows: Record<string, string | number | null>[];
}

export async function salesSummary(
  db: Client,
  orgId: string,
  groupBy: Grouping,
  from: string | null,
  to: string | null,
  limit: number,
): Promise<SalesSummary> {
  const range = [orgId, from, to];
  const grouped = await db.query<Record<string, string | number | null>>(totalsSql(groupBy, IN_RANGE, "$4"), [...range, limit]);
  const count = await db.query<{ groups: number }>(`SELECT count(*)::int AS groups FROM (${totalsSql(groupBy, IN_RANGE)}) g`, range);
  const total = await db.query<{ orders: number; revenue: number }>(TOTAL_SQL, range);
  return { total: total.rows[0], groups: count.rows[0].groups, rows: grouped.rows };
}
