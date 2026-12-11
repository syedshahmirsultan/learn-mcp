import type { Client } from "pg";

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

export async function insertOrder(db: Client, orgId: string, order: NewOrder): Promise<CreatedOrder> {
  const customer = await db.query<{ customer_id: number; name: string }>(
    "SELECT customer_id, name FROM customers WHERE org_id = $1 AND lower(email) = lower($2)",
    [orgId, order.customerEmail],
  );
  if (customer.rows.length === 0) {
    throw new OrderInputError(
      `No customer with the email ${order.customerEmail}. Check the email with the user (list_orders shows customers' names), or ask them to add the customer first.`,
    );
  }

  // Products by name, any case. Today's list_price is read here, in the same
  // transaction as the insert, so the price stored is the price at the moment
  // of sale.
  const names = order.items.map((i) => i.product);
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

  // The next order number for this company, SO-<n>. The advisory lock makes
  // two orders being created at the same moment for the same company take
  // turns here, so they can't both pick the same number. It is released
  // automatically at COMMIT or ROLLBACK.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 6))", [orgId]);
  const next = await db.query<{ order_no: string }>(
    `SELECT 'SO-' || (coalesce(max(substring(order_no FROM '^SO-([0-9]+)$')::int), 1000) + 1) AS order_no
       FROM orders WHERE org_id = $1`,
    [orgId],
  );

  const inserted = await db.query<{ order_id: number; order_no: string; order_date: string }>(
    `INSERT INTO orders (org_id, order_no, customer_id, order_date)
     VALUES ($1, $2, $3, $4::date)
     RETURNING order_id, order_no, to_char(order_date, 'YYYY-MM-DD') AS order_date`,
    [orgId, next.rows[0].order_no, customer.rows[0].customer_id, order.orderDate],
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

  return {
    order_no,
    order_date,
    customer: customer.rows[0].name,
    lines: lines.rows,
    // Money: round the sum to paisa, so float addition never shows 0.30000000000000004.
    total: Math.round(lines.rows.reduce((s, l) => s + l.line_total, 0) * 100) / 100,
  };
}
