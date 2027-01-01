import type { Client } from "pg";
import { lastOrderNumber } from "../sales/create-order";
import { recordThresholdReached } from "../events/sales-events";
import type { TenantEnvelope } from "../tenant/context";
import type { ValidRow } from "./rows";

/**
 * The SQL for the imports and import_rows tables (migrations 0015 and 0016). Each function runs inside a
 * forTenant transaction, and filters by company itself as well.
 */

export type ImportStatus = "sending" | "queued" | "refused";

export interface ImportRecord {
  import_id: string;
  created_by: string;
  total_rows: number;
  status: ImportStatus;
}

/**
 * Records a new import, or finds the company's earlier import of the same
 * file. Two calls at the same moment can't both be new: the second waits for
 * the first at UNIQUE (org_id, file_hash), then finds its row.
 */
export async function startImport(
  db: Client,
  orgId: string,
  input: { userId: string; fileHash: string; totalRows: number },
): Promise<{ record: ImportRecord; isNew: boolean }> {
  const inserted = await db.query<ImportRecord>(
    `INSERT INTO imports (org_id, created_by, file_hash, total_rows)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, file_hash) DO NOTHING
     RETURNING import_id, created_by, total_rows, status`,
    [orgId, input.userId, input.fileHash, input.totalRows],
  );
  if (inserted.rows[0]) return { record: inserted.rows[0], isNew: true };
  return { record: (await findImportOfFile(db, orgId, input.fileHash))!, isNew: false };
}

/** The company's earlier import of this same file, if there is one. */
export async function findImportOfFile(db: Client, orgId: string, hash: string): Promise<ImportRecord | undefined> {
  const { rows } = await db.query<ImportRecord>("SELECT import_id, created_by, total_rows, status FROM imports WHERE org_id = $1 AND file_hash = $2", [orgId, hash]);
  return rows[0];
}

/** Every message is on the queue. Only from "sending": the consumer may already have refused the import. */
export async function markQueued(db: Client, orgId: string, importId: string): Promise<void> {
  await db.query("UPDATE imports SET status = 'queued' WHERE org_id = $1 AND import_id = $2 AND status = 'sending'", [orgId, importId]);
}

/** The company's import with this ID, if it has one. Another company's import looks like no import at all. */
export async function findImport(db: Client, orgId: string, importId: string): Promise<ImportRecord | undefined> {
  const { rows } = await db.query<ImportRecord>(
    "SELECT import_id, created_by, total_rows, status FROM imports WHERE org_id = $1 AND import_id = $2",
    [orgId, importId],
  );
  return rows[0];
}

/** Stops an import for good. The rows it already handled stay as they are. */
export async function refuseImport(db: Client, orgId: string, importId: string, reason: string): Promise<void> {
  await db.query(
    "UPDATE imports SET status = 'refused', refused_reason = $3 WHERE org_id = $1 AND import_id = $2 AND status <> 'refused'",
    [orgId, importId, reason],
  );
}

/** Which of these row numbers already have a result, from an earlier delivery. */
export async function handledRows(db: Client, orgId: string, importId: string, rowNumbers: number[]): Promise<Set<number>> {
  const { rows } = await db.query<{ row_number: number }>(
    "SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])",
    [orgId, importId, rowNumbers],
  );
  return new Set(rows.map((r) => r.row_number));
}

/**
 * The company's customer and product for each row, any case, as create_order
 * finds them. One query for all rows, not one per row: a message has up to 50.
 * An ID is null when the company has no such customer or product.
 */
export async function lookUp(db: Client, orgId: string, rows: ValidRow[]): Promise<{ customerId: number | null; productId: number | null }[]> {
  const found = await db.query<{ customer_id: number | null; product_id: number | null }>(
    `SELECT (SELECT min(c.customer_id) FROM customers c WHERE c.org_id = $1 AND lower(c.email) = lower(w.email)) AS customer_id,
            (SELECT min(p.product_id)  FROM products p  WHERE p.org_id = $1 AND lower(p.name)  = lower(w.product)) AS product_id
       FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS w(email, product, n)
      ORDER BY w.n`,
    [orgId, rows.map((r) => r.customerEmail), rows.map((r) => r.product)],
  );
  return found.rows.map((r) => ({ customerId: r.customer_id, productId: r.product_id }));
}

/**
 * Saves one order, with one line, for each row, and records each row as done.
 * Runs inside the caller's transaction, so a row's order and its record are
 * saved together or not at all. Call lockOrders first: it keeps two
 * transactions from picking the same order numbers.
 *
 * No order.created here: a file of 500 rows would send 500 alerts. The orders
 * do count towards the monthly target, so sales.threshold_reached is recorded
 * if they reach it.
 */
export async function saveOrders(
  db: Client,
  tenant: TenantEnvelope,
  importId: string,
  orders: { row: ValidRow; customerId: number; productId: number }[],
): Promise<void> {
  if (orders.length === 0) return;
  const { orgId } = tenant;
  const last = await lastOrderNumber(db, orgId);
  const orderNos = orders.map((_, i) => `SO-${last + 1 + i}`);
  const inserted = await db.query<{ order_id: number; order_no: string }>(
    `INSERT INTO orders (org_id, order_no, customer_id, order_date)
     SELECT $1, w.order_no, w.customer_id, w.order_date
       FROM unnest($2::text[], $3::int[], $4::date[]) AS w(order_no, customer_id, order_date)
     RETURNING order_id, order_no`,
    [orgId, orderNos, orders.map((o) => o.customerId), orders.map((o) => o.row.orderDate)],
  );
  const idOf = new Map(inserted.rows.map((r) => [r.order_no, r.order_id]));
  const orderIds = orderNos.map((no) => idOf.get(no)!);

  // The price from the file, or the list price where the file gives none.
  await db.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, w.order_id, p.product_id, w.quantity, coalesce(w.unit_price, p.list_price)
       FROM unnest($2::int[], $3::int[], $4::int[], $5::numeric[]) AS w(order_id, product_id, quantity, unit_price)
       JOIN products p ON p.org_id = $1 AND p.product_id = w.product_id`,
    [orgId, orderIds, orders.map((o) => o.productId), orders.map((o) => o.row.quantity), orders.map((o) => o.row.unitPrice)],
  );
  // No ON CONFLICT here: if a row somehow had a result already, this must
  // fail and take the new orders with it.
  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, order_id)
     SELECT $1, $2, w.row_number, w.order_id FROM unnest($3::int[], $4::int[]) AS w(row_number, order_id)`,
    [orgId, importId, orders.map((o) => o.row.row), orderIds],
  );
  await recordThresholdReached(db, tenant, orderIds);
}

/** Records rows that failed, each with its reason. A row that already has a result keeps it. */
export async function failRows(db: Client, orgId: string, importId: string, failed: { row: number; reason: string }[]): Promise<void> {
  if (failed.length === 0) return;
  await db.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, reason)
     SELECT $1, $2, w.row_number, w.reason FROM unnest($3::int[], $4::text[]) AS w(row_number, reason)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, failed.map((f) => f.row), failed.map((f) => f.reason)],
  );
}
