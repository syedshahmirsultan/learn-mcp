import type { Client } from "pg";

/** Does the caller's company have any orders yet? (Tools say so, instead of showing an empty table as an answer.) */
export async function hasOrders(db: Client, orgId: string): Promise<boolean> {
  const { rows } = await db.query<{ has: boolean }>("SELECT EXISTS (SELECT 1 FROM orders WHERE org_id = $1) AS has", [orgId]);
  return rows[0].has;
}

/** Does the caller's company have the flat spreadsheet (staging.flat_sales)? */
export async function hasFlatSales(db: Client, orgId: string): Promise<boolean> {
  const { rows } = await db.query<{ has: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1) AS has",
    [orgId],
  );
  return rows[0].has;
}
