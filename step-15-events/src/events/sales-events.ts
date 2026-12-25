import type { Client } from "pg";
import type { TenantEnvelope } from "../tenant/context";
import { orderCreated, salesThresholdReached } from "./definitions";
import { recordEvent } from "./outbox";

/**
 * When the two events happen. Both functions run inside the transaction that
 * saves the order, after lockOrders, so no other order of the company can be
 * saved between adding up the month and committing.
 */

export async function recordOrderCreated(
  db: Client,
  tenant: TenantEnvelope,
  order: { order_no: string; order_date: string; total: number; lines: unknown[] },
): Promise<void> {
  await recordEvent(db, tenant, orderCreated, {
    order_no: order.order_no,
    order_date: order.order_date,
    total: order.total,
    line_count: order.lines.length,
  });
}

/**
 * Records sales.threshold_reached if these new orders took a month from below
 * the monthly target to the target or past it.
 *
 * - The month is the one each ORDER is dated in. An import can touch several.
 * - The target is read here, from Neon, not from the settings cache, which can
 *   be a minute old.
 * - A month already past the target when the target is set doesn't count:
 *   nothing crossed it.
 *
 * The query adds up each month order by order, the new orders last, and looks
 * for the one new order where the total passes the target. Money is compared
 * in Postgres as numeric, so there are no rounding surprises.
 */
export async function recordThresholdReached(db: Client, tenant: TenantEnvelope, newOrderIds: number[]): Promise<void> {
  const { rows } = await db.query<{ month: string; order_no: string; total: number; threshold: number; currency: string }>(
    `WITH months AS (
       SELECT DISTINCT date_trunc('month', o.order_date::timestamp)::date AS first_day, s.monthly_target, s.currency
         FROM orders o
         JOIN company_settings s ON s.org_id = o.org_id AND s.monthly_target IS NOT NULL
        WHERE o.org_id = $1 AND o.order_id = ANY($2::int[])
     ), order_totals AS (
       SELECT m.first_day, m.monthly_target, m.currency, o.order_no, o.order_id,
              o.order_id = ANY($2::int[]) AS is_new, sum(i.quantity * i.unit_price) AS total
         FROM months m
         JOIN orders o      ON o.org_id = $1 AND o.order_date >= m.first_day AND o.order_date < m.first_day + interval '1 month'
         JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
        GROUP BY m.first_day, m.monthly_target, m.currency, o.order_no, o.order_id
     ), running AS (
       SELECT *, sum(total) OVER (PARTITION BY first_day ORDER BY is_new, order_id) AS month_total FROM order_totals
     )
     SELECT to_char(first_day, 'YYYY-MM') AS month, order_no, month_total::float8 AS total,
            monthly_target::float8 AS threshold, currency
       FROM running
      WHERE is_new AND month_total - total < monthly_target AND month_total >= monthly_target
      ORDER BY first_day`,
    [tenant.orgId, newOrderIds],
  );
  for (const row of rows) await recordEvent(db, tenant, salesThresholdReached, row);
}
