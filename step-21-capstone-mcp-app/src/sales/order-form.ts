import type { Client } from "pg";

/**
 * What the OrderForm widget needs to fill its pickers: the company's
 * customers and products, by name. Runs inside forTenant (row-level security
 * on), and still names the company ($1) in every query, like the rest of
 * src/sales, so a missing policy could never widen it.
 */

export interface FormCustomer {
  name: string;
  email: string;
  city: string;
}
export interface FormProduct {
  name: string;
  category: string;
  list_price: number;
}
export interface OrderFormOptions {
  customers: FormCustomer[];
  products: FormProduct[];
  /** True when there are more than MAX_OPTIONS of either, so the lists were cut. */
  truncated: boolean;
}

/** Enough for a small distributor's whole catalogue, small enough for any host (~40 KB at most). */
export const MAX_OPTIONS = 200;

export async function orderFormOptions(db: Client, orgId: string): Promise<OrderFormOptions> {
  const customers = await db.query<FormCustomer>(
    "SELECT name, email, city FROM customers WHERE org_id = $1 ORDER BY lower(name), email LIMIT $2",
    [orgId, MAX_OPTIONS + 1],
  );
  const products = await db.query<FormProduct>(
    `SELECT p.name, c.name AS category, p.list_price::float8 AS list_price
       FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1
      ORDER BY lower(p.name)
      LIMIT $2`,
    [orgId, MAX_OPTIONS + 1],
  );
  return {
    customers: customers.rows.slice(0, MAX_OPTIONS),
    products: products.rows.slice(0, MAX_OPTIONS),
    truncated: customers.rows.length > MAX_OPTIONS || products.rows.length > MAX_OPTIONS,
  };
}
