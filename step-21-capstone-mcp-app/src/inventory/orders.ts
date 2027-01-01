import type { Client } from "pg";
import { z } from "zod";
import { CURRENCY, fromCursor, InventoryError, missing, noSuch, noSuchOrder, orderName, TODAY, toCursor } from "./common";
import { addMovements, lockLevels, round3 } from "./stock";

/** Purchase orders: a draft, then placed by a manager, then received, in one go or in parts. */

export const STATES = ["draft", "placed", "partly_received", "received", "cancelled"] as const;
/** What a list can be narrowed to. */
export const SHOW = [...STATES, "open", "late"] as const;

const summaryFields = {
  order_number: z.string().describe("Such as PO-1001."),
  state: z.enum(STATES).describe("partly_received and received are worked out from the deliveries."),
  late: z.boolean().describe("True when it was expected before today and something is still missing."),
  supplier_id: z.number().int(),
  supplier: z.string(),
  expected_on: z.string().nullable().describe("YYYY-MM-DD"),
  lines: z.number().int().describe("How many products are on it."),
  total: z.number().describe("Quantity times cost, added up over the lines that have a cost."),
  lines_without_cost: z.number().int().describe("Lines whose cost isn't known, so they aren't in total."),
  created_at: z.string().describe("ISO 8601, UTC"),
};
export const OrderSummary = z.object(summaryFields);
export type OrderSummary = z.infer<typeof OrderSummary>;

export const OrderLine = z.object({
  product_id: z.number().int(),
  name: z.string(),
  size: z.string(),
  unit: z.string(),
  quantity: z.number(),
  unit_cost: z.number().nullable(),
  received: z.number(),
  outstanding: z.number().describe("Still to come."),
});
export type OrderLine = z.infer<typeof OrderLine>;

export const Order = z.object({
  ...summaryFields,
  currency: z.string().nullable().describe("Null: the company has no settings yet, so don't assume one."),
  supplier_phone: z.string().nullable(),
  notes: z.string().nullable(),
  placed_at: z.string().nullable(),
  cancelled_at: z.string().nullable(),
  items: z.array(OrderLine),
});
export type Order = z.infer<typeof Order>;

// $1 is the company.
export const SUMMARY = `
  SELECT o.po_number, o.status, o.supplier_id::float8 AS supplier_id, s.name AS supplier, s.phone AS supplier_phone, o.expected_on::text AS expected_on,
         o.notes, o.created_at, o.placed_at, o.cancelled_at,
         t.lines, t.total, t.lines_without_cost,
         CASE WHEN o.status <> 'placed' THEN o.status WHEN t.complete THEN 'received' WHEN t.some THEN 'partly_received' ELSE 'placed' END AS state,
         coalesce(o.status = 'placed' AND NOT t.complete AND o.expected_on < ${TODAY}, false) AS late
    FROM purchase_orders o
    JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
   CROSS JOIN LATERAL (
         SELECT count(*)::int AS lines, coalesce(round(sum(l.quantity * l.unit_cost), 2), 0)::float8 AS total,
                (count(*) FILTER (WHERE l.unit_cost IS NULL))::int AS lines_without_cost,
                coalesce(bool_and(r.received >= l.quantity), false) AS complete, coalesce(bool_or(r.received > 0), false) AS some
           FROM purchase_order_lines l
          CROSS JOIN LATERAL (
                SELECT coalesce(sum(m.quantity), 0) AS received FROM stock_movements m
                 WHERE m.org_id = l.org_id AND m.po_number = l.po_number AND m.product_id = l.product_id) r
          WHERE l.org_id = o.org_id AND l.po_number = o.po_number) t
   WHERE o.org_id = $1`;

interface Row {
  po_number: number;
  created_at: Date;
  placed_at: Date | null;
  cancelled_at: Date | null;
}
const shape = (r: Row) => ({ ...r, order_number: orderName(r.po_number), created_at: r.created_at.toISOString(), placed_at: r.placed_at?.toISOString() ?? null, cancelled_at: r.cancelled_at?.toISOString() ?? null });

/** One page of orders, newest first. */
export async function readOrders(db: Client, orgId: string, filter: { show?: (typeof SHOW)[number]; supplierId?: number }, limit: number, cursor?: string) {
  const before = fromCursor(cursor, z.tuple([z.number()]))?.[0] ?? null;
  const cte = `WITH orders AS (SELECT * FROM (${SUMMARY}) x
      WHERE ($2::text IS NULL OR state = $2 OR ($2 = 'open' AND state IN ('placed', 'partly_received')) OR ($2 = 'late' AND late))
        AND ($3::float8 IS NULL OR supplier_id = $3::float8))`;
  const params = [orgId, filter.show ?? null, filter.supplierId ?? null];
  const { rows: [totals] } = await db.query<{ matching: number; currency: string | null }>(`${cte} SELECT count(*)::int AS matching, ${CURRENCY} AS currency FROM orders`, params);
  const { rows } = await db.query<Row>(`${cte} SELECT * FROM orders WHERE $4::int IS NULL OR po_number < $4 ORDER BY po_number DESC LIMIT $5`, [...params, before, limit + 1]);
  const page = rows.slice(0, limit);
  return {
    orders: page.map((r) => OrderSummary.parse(shape(r))),
    matching: totals.matching,
    currency: totals.currency,
    nextCursor: rows.length > limit ? toCursor([page.at(-1)!.po_number]) : null,
  };
}

/** One order with its lines. */
export async function readOrder(db: Client, orgId: string, po: number): Promise<Order> {
  const { rows: [order] } = await db.query<Row>(`SELECT x.*, ${CURRENCY} AS currency FROM (${SUMMARY} AND o.po_number = $2) x`, [orgId, po]);
  if (!order) throw noSuchOrder(po);
  const { rows: items } = await db.query<Omit<OrderLine, "outstanding">>(
    `SELECT l.product_id::float8 AS product_id, p.name, p.size, p.unit, l.quantity::float8 AS quantity, l.unit_cost::float8 AS unit_cost,
            (SELECT coalesce(sum(m.quantity), 0)::float8 FROM stock_movements m WHERE m.org_id = $1 AND m.po_number = l.po_number AND m.product_id = l.product_id) AS received
       FROM purchase_order_lines l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
      WHERE l.org_id = $1 AND l.po_number = $2 ORDER BY l.line_no`,
    [orgId, po],
  );
  const open = (order as unknown as { status: string }).status === "placed";
  return Order.parse({ ...shape(order), items: items.map((i) => ({ ...i, outstanding: open ? Math.max(0, round3(i.quantity - i.received)) : 0 })) });
}

/** Locks the order, so that two people can't place, change or receive it at the same moment. */
async function lockOrder(db: Client, orgId: string, po: number): Promise<"draft" | "placed" | "cancelled"> {
  const { rows } = await db.query<{ status: "draft" | "placed" | "cancelled" }>("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_number = $2 FOR UPDATE", [orgId, po]);
  if (!rows[0]) throw noSuchOrder(po);
  return rows[0].status;
}

export interface DraftInput {
  /** Leave out for a new draft. */
  po?: number;
  supplier_id: number;
  expected_on?: string;
  notes?: string;
  lines: { product_id: number; quantity: number; unit_cost?: number }[];
}

/** Writes a new draft, or replaces the whole content of one. A draft does nothing until a manager places it. */
export async function saveDraft(db: Client, orgId: string, userId: string, input: DraftInput): Promise<Order> {
  if (input.po !== undefined) {
    const status = await lockOrder(db, orgId, input.po);
    if (status !== "draft") throw new InventoryError(`${orderName(input.po)} is ${status}, and only a draft can be changed. Nothing was changed. Write a new draft instead.`);
  }
  const { rows: [supplier] } = await db.query<{ active: boolean; late: boolean }>(
    `SELECT active, coalesce($3::date < ${TODAY}, false) AS late FROM suppliers WHERE org_id = $1 AND supplier_id = $2`,
    [orgId, input.supplier_id, input.expected_on ?? null],
  );
  if (!supplier) throw noSuch("supplier", [input.supplier_id]);
  if (!supplier.active) throw new InventoryError(`Supplier ${input.supplier_id} isn't used any more. Nothing was saved. Choose another supplier, or ask a manager to make this one active again with save_supplier.`);
  if (supplier.late) throw new InventoryError("expected_on is in the past. Nothing was saved. Send a later day, or leave it out.");

  const ids = input.lines.map((l) => l.product_id);
  const { rows: products } = await db.query<{ id: number; active: boolean; unit_cost: number | null }>(
    `SELECT p.product_id::float8 AS id, p.active, sp.unit_cost::float8 AS unit_cost
       FROM products p LEFT JOIN supplier_products sp ON sp.org_id = p.org_id AND sp.product_id = p.product_id AND sp.supplier_id = $3
      WHERE p.org_id = $1 AND p.product_id = ANY($2::bigint[])`,
    [orgId, ids, input.supplier_id],
  );
  const unknown = missing(ids, products.map((p) => p.id));
  if (unknown.length) throw noSuch("product", unknown);
  const retired = products.filter((p) => !p.active).map((p) => p.id);
  if (retired.length) throw new InventoryError(`Product ${retired.join(", ")} isn't used any more, so it can't be ordered. Nothing was saved.`);

  let po = input.po;
  if (po === undefined) {
    const { rows } = await db.query<{ n: number }>(
      `INSERT INTO purchase_order_counters AS c (org_id, last_number) VALUES ($1, 1001)
       ON CONFLICT (org_id) DO UPDATE SET last_number = c.last_number + 1 RETURNING last_number AS n`,
      [orgId],
    );
    po = rows[0].n;
    await db.query("INSERT INTO purchase_orders (org_id, po_number, supplier_id, expected_on, notes, created_by) VALUES ($1, $2, $3, $4, $5, $6)", [
      orgId, po, input.supplier_id, input.expected_on ?? null, input.notes ?? null, userId,
    ]);
  } else {
    await db.query("UPDATE purchase_orders SET supplier_id = $3, expected_on = $4, notes = $5 WHERE org_id = $1 AND po_number = $2", [
      orgId, po, input.supplier_id, input.expected_on ?? null, input.notes ?? null,
    ]);
    await db.query("DELETE FROM purchase_order_lines WHERE org_id = $1 AND po_number = $2", [orgId, po]);
  }
  // No cost given: a copy of what this supplier usually asks, if we know it.
  const usual = new Map(products.map((p) => [p.id, p.unit_cost]));
  await db.query(
    `INSERT INTO purchase_order_lines (org_id, po_number, product_id, line_no, quantity, unit_cost)
     SELECT $1, $2, x.product_id, x.line_no, x.quantity, x.unit_cost
       FROM jsonb_to_recordset($3::jsonb) AS x(product_id bigint, line_no smallint, quantity numeric, unit_cost numeric)`,
    [orgId, po, JSON.stringify(input.lines.map((l, i) => ({ ...l, line_no: i + 1, unit_cost: l.unit_cost ?? usual.get(l.product_id) ?? null })))],
  );
  return readOrder(db, orgId, po);
}

/** Records that the supplier agreed to the order. Managers only: the TOOL checks the role. Placing it again changes nothing. */
export async function placeOrder(db: Client, orgId: string, userId: string, po: number): Promise<{ order: Order; already: boolean }> {
  const status = await lockOrder(db, orgId, po);
  if (status === "cancelled") throw new InventoryError(`${orderName(po)} was cancelled, so it can't be placed. Nothing was changed. Write a new draft with save_draft_order.`);
  if (status === "draft") {
    // No day given: the supplier's usual number of days from today, if we know it.
    await db.query(
      `UPDATE purchase_orders o SET status = 'placed', placed_by = $3, placed_at = now(),
              expected_on = coalesce(o.expected_on, ${TODAY} + (SELECT lead_days FROM suppliers s WHERE s.org_id = $1 AND s.supplier_id = o.supplier_id)::int)
        WHERE o.org_id = $1 AND o.po_number = $2`,
      [orgId, po, userId],
    );
  }
  return { order: await readOrder(db, orgId, po), already: status === "placed" };
}

/** Cancels a draft, or whatever of a placed order hasn't come yet. Managers only: the TOOL checks the role. */
export async function cancelOrder(db: Client, orgId: string, userId: string, po: number): Promise<{ order: Order; already: boolean }> {
  const status = await lockOrder(db, orgId, po);
  const before = await readOrder(db, orgId, po);
  if (before.state === "received") throw new InventoryError(`Everything on ${orderName(po)} has been received, so there is nothing left to cancel. Nothing was changed.`);
  if (status !== "cancelled") await db.query("UPDATE purchase_orders SET status = 'cancelled', cancelled_by = $3, cancelled_at = now() WHERE org_id = $1 AND po_number = $2", [orgId, po, userId]);
  return { order: status === "cancelled" ? before : await readOrder(db, orgId, po), already: status === "cancelled" };
}

/**
 * Goods that came for a placed order. Never more than is still to come: that is
 * what stops a delivery from being received twice. No lines: everything still to come.
 */
export async function receiveDelivery(db: Client, orgId: string, userId: string, po: number, lines?: { product_id: number; quantity: number }[], note?: string) {
  const status = await lockOrder(db, orgId, po);
  if (status !== "placed") throw new InventoryError(`${orderName(po)} is ${status === "draft" ? "still a draft, and a manager has to place it first" : "cancelled"}. Nothing was received.`);
  const before = await readOrder(db, orgId, po);
  const outstanding = new Map(before.items.map((i) => [i.product_id, i.outstanding]));
  const came = lines ?? before.items.filter((i) => i.outstanding > 0).map((i) => ({ product_id: i.product_id, quantity: i.outstanding }));
  if (came.length === 0) throw new InventoryError(`Everything on ${orderName(po)} has been received already. Nothing was changed.`);
  for (const { product_id, quantity } of came) {
    const left = outstanding.get(product_id);
    if (left === undefined) throw new InventoryError(`Product ${product_id} isn't on ${orderName(po)}. Nothing was received. For goods that weren't ordered, use record_stock_movement with kind received.`);
    if (quantity > left) {
      throw new InventoryError(
        `Only ${left} of product ${product_id} is still to come on ${orderName(po)}, so ${quantity} can't be received. Nothing was received. Maybe this delivery is recorded already: check with show_purchase_order. If more really came, record the extra with record_stock_movement.`,
      );
    }
  }
  await lockLevels(db, orgId, came.map((l) => l.product_id));
  await addMovements(db, orgId, userId, came.map((l) => ({ ...l, reason: "received" as const, note, po_number: po })));
  return { order: await readOrder(db, orgId, po), received: came };
}
