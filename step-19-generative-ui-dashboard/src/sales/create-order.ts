import type { Client } from "pg";
import { recordOrderCreated, recordThresholdReached } from "../events/sales-events";
import type { TenantEnvelope } from "../tenant/context";

/**
 * The SQL behind create_order. Runs inside ONE transaction (the tool calls it
 * through forTenant), so the order and all its lines are saved
 * together, or not at all.
 *
 * Every lookup is by the caller's company ($1) and a value the user knows
 * (a customer's email, a product's name), never an id the model could guess
 * from another company.
 */

export interface NewOrder {
  customerEmail: string;
  orderDate: string;
  items: { product: string; quantity: number }[];
}

export interface CreatedOrder {
  order_no: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}

/** A problem with the request that the user can fix; nothing was saved. */
export class OrderInputError extends Error {}

/** Today's date in UTC, YYYY-MM-DD. */
export const todayUtc = () => new Date().toISOString().slice(0, 10);

/** Why an order can't have this date, or null when it can. */
export function orderDateProblem(date: string): string | null {
  if (date > todayUtc()) return `orderDate ${date} is in the future. Use today's date or an earlier one.`;
  if (date < "2000-01-01") return `orderDate ${date} is too early. Use a date from 2000 onwards.`;
  return null;
}

/** A message when one product is on two lines (any case), or null. */
export function duplicateProduct(items: { product: string }[]): string | null {
  const seen = new Set<string>();
  for (const { product } of items) {
    if (seen.has(product.toLowerCase())) {
      return `"${product}" appears more than once. Put each product on one line and add the quantities together.`;
    }
    seen.add(product.toLowerCase());
  }
  return null;
}

/** The company's customer with this email, any case. */
export async function findCustomer(db: Client, orgId: string, email: string): Promise<{ customer_id: number; name: string }> {
  const customer = await db.query<{ customer_id: number; name: string }>(
    "SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(email) = lower($2)",
    [orgId, email],
  );
  if (customer.rows.length === 0) {
    throw new OrderInputError(
      `No customer with the email ${email}. Check the email with the user (list_orders shows customers' names), or ask them to add the customer first.`,
    );
  }
  return customer.rows[0];
}

/** The company's products with these names, any case, keyed by the lowercased name asked for. */
export async function findProducts(db: Client, orgId: string, names: string[]): Promise<Map<string, { product_id: number; name: string }>> {
  const products = await db.query<{ wanted: string; product_id: number; name: string }>(
    `SELECT w.name AS wanted, p.product_id, p.name
       FROM unnest($2::text[]) AS w(name)
       JOIN products p ON p.org_id = $1 AND lower(p.name) = lower(w.name)`,
    [orgId, names],
  );
  const found = new Map(products.rows.map((r) => [r.wanted.toLowerCase(), r]));
  const missing = names.filter((n) => !found.has(n.toLowerCase()));
  if (missing.length) {
    throw new OrderInputError(
      `No product named ${missing.map((n) => `"${n}"`).join(", ")}. Use the exact product name (get_sales_summary with groupBy "product" lists them), then try again.`,
    );
  }
  return found;
}

/** What an order would be if it were saved now, at today's list prices. Saves nothing. */
export async function previewOrder(db: Client, orgId: string, order: NewOrder): Promise<Omit<CreatedOrder, "order_no">> {
  const customer = await findCustomer(db, orgId, order.customerEmail);
  const found = await findProducts(db, orgId, order.items.map((i) => i.product));
  const { rows } = await db.query<{ product_id: number; price: number }>(
    "SELECT product_id, list_price::float8 AS price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])",
    [orgId, [...found.values()].map((p) => p.product_id)],
  );
  const prices = new Map(rows.map((r) => [r.product_id, r.price]));
  const lines = order.items.map(({ product, quantity }) => {
    const { product_id, name } = found.get(product.toLowerCase())!;
    const unit_price = prices.get(product_id)!;
    return { product: name, quantity, unit_price, line_total: Math.round(quantity * unit_price * 100) / 100 };
  });
  return { order_date: order.orderDate, customer: customer.name, lines, total: totalOf(lines) };
}

/**
 * Two orders being created at the same moment for the same company take turns
 * from here on. Released automatically at COMMIT or ROLLBACK; taking it twice
 * in one transaction is fine.
 */
export const lockOrders = (db: Client, orgId: string) => db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 6))", [orgId]);

/** The highest number in the company's SO-<n> order numbers, 1000 when there are none. Call lockOrders first. */
export async function lastOrderNumber(db: Client, orgId: string): Promise<number> {
  const { rows } = await db.query<{ last: number }>(
    "SELECT coalesce(max(substring(order_no FROM '^SO-([0-9]+)$')::int), 1000) AS last FROM orders WHERE org_id = $1",
    [orgId],
  );
  return rows[0].last;
}

/**
 * Saves a draft as an order, ONCE. If this draft's order is already saved (an
 * earlier submit was cut off before it could clear the draft), returns that
 * order and saves nothing.
 *
 * The lock comes first, so a second submit waits for the first to commit and
 * then sees its order. The UNIQUE (org_id, draft_id) of migration 0014 is the
 * guarantee behind it. This check also runs before the customer and products
 * are looked up: a product renamed since must not make a saved order look
 * like one that failed.
 */
export async function submitDraftOrder(
  db: Client,
  tenant: TenantEnvelope,
  draftId: string,
  order: NewOrder,
): Promise<{ order: CreatedOrder; alreadySaved: boolean }> {
  const { orgId } = tenant;
  await lockOrders(db, orgId);
  const saved = await orderFromDraft(db, orgId, draftId);
  if (saved) return { order: saved, alreadySaved: true };
  return { order: await insertOrder(db, tenant, order, draftId), alreadySaved: false };
}

/** The company's saved order that was made from this draft, if there is one. */
async function orderFromDraft(db: Client, orgId: string, draftId: string): Promise<CreatedOrder | null> {
  const { rows } = await db.query<{ order_no: string; order_date: string; customer: string } & CreatedOrder["lines"][number]>(
    `SELECT o.order_no, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, c.name AS customer,
            p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, (i.quantity * i.unit_price)::float8 AS line_total
       FROM orders o
       JOIN customers c   ON c.org_id = o.org_id AND c.customer_id = o.customer_id
       JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       JOIN products p    ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE o.org_id = $1 AND o.draft_id = $2
      ORDER BY p.name`,
    [orgId, draftId],
  );
  if (rows.length === 0) return null;
  const { order_no, order_date, customer } = rows[0];
  const lines = rows.map(({ product, quantity, unit_price, line_total }) => ({ product, quantity, unit_price, line_total }));
  return { order_no, order_date, customer, lines, total: totalOf(lines) };
}

// Money: round the sum to paisa, so float addition never shows 0.30000000000000004.
const totalOf = (lines: { line_total: number }[]) => Math.round(lines.reduce((s, l) => s + l.line_total, 0) * 100) / 100;

/**
 * Saves the order and records its events in the same transaction (the outbox,
 * migration 0019): order.created, and sales.threshold_reached if this order
 * took its month to the company's target. If anything here fails, all of it
 * rolls back, so no event is ever sent for an order that wasn't saved.
 *
 * draftId: only from submitDraftOrder; null for an order that wasn't a draft.
 */
export async function insertOrder(db: Client, tenant: TenantEnvelope, order: NewOrder, draftId: string | null = null): Promise<CreatedOrder> {
  const { orgId } = tenant;
  const customer = await findCustomer(db, orgId, order.customerEmail);
  const found = await findProducts(db, orgId, order.items.map((i) => i.product));

  // The next order number for this company, SO-<n>. The lock keeps two orders
  // created at the same moment from picking the same number.
  await lockOrders(db, orgId);
  const orderNo = `SO-${(await lastOrderNumber(db, orgId)) + 1}`;

  const inserted = await db.query<{ order_id: number; order_no: string; order_date: string }>(
    `INSERT INTO orders (org_id, order_no, customer_id, order_date, draft_id)
     VALUES ($1, $2, $3, $4::date, $5)
     RETURNING order_id, order_no, to_char(order_date, 'YYYY-MM-DD') AS order_date`,
    [orgId, orderNo, customer.customer_id, order.orderDate, draftId],
  );
  const { order_id, order_no, order_date } = inserted.rows[0];

  // All lines in one statement, each with unit_price copied from today's
  // list_price (the step 5 design: the price paid is frozen on the line).
  const lines = await db.query<{ product: string; quantity: number; unit_price: number; line_total: number }>(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2, p.product_id, w.quantity, p.list_price
       FROM unnest($3::int[], $4::int[]) AS w(product_id, quantity)
       JOIN products p ON p.org_id = $1 AND p.product_id = w.product_id
     RETURNING (SELECT name FROM products WHERE org_id = $1 AND product_id = order_items.product_id) AS product,
               quantity, unit_price::float8 AS unit_price, (quantity * unit_price)::float8 AS line_total`,
    [
      orgId,
      order_id,
      order.items.map((i) => found.get(i.product.toLowerCase())!.product_id),
      order.items.map((i) => i.quantity),
    ],
  );

  const created = { order_no, order_date, customer: customer.name, lines: lines.rows, total: totalOf(lines.rows) };
  await recordOrderCreated(db, tenant, created);
  await recordThresholdReached(db, tenant, [order_id]);
  return created;
}
