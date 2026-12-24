import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { seedDemoInto } from "./sales";

/**
 * Two companies for the isolation tests, set up once per test file:
 * - A: a copy of the demo data (119 orders, revenue 1,127,970).
 * - B: the same copy, PLUS a customer, product and order that only B has.
 *   Their names contain MARKER, so a test can search every response A gets
 *   for that word: if it ever appears, B's data leaked to A.
 */
export const MARKER = "Zmarker";
export const B_EMAIL = "zmarker.buyer@company-b.test";
export const B_PRODUCT = `${MARKER} Widget`;

export interface TwoCompanies {
  a: TestUser;
  b: TestUser;
}

let setup: Promise<TwoCompanies> | undefined;

export function twoCompanies(): Promise<TwoCompanies> {
  return (setup ??= (async () => {
    const [a, b] = await Promise.all([signUpTestUser("Company A admin"), signUpTestUser("Company B admin")]);
    await Promise.all([seedDemoInto(a.orgId), seedDemoInto(b.orgId)]);
    await withOwnerDb(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
      await db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, 'Quetta')", [
        b.orgId,
        `${MARKER} Buyer`,
        B_EMAIL,
      ]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price)
         SELECT $1, min(category_id), $2, 999 FROM categories WHERE org_id = $1`,
        [b.orgId, B_PRODUCT],
      );
      await db.query(
        `INSERT INTO orders (org_id, order_no, customer_id, order_date)
         SELECT $1, 'SO-9999', customer_id, '2025-12-31' FROM customers WHERE org_id = $1 AND email = $2`,
        [b.orgId, B_EMAIL],
      );
      await db.query(
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT $1, o.order_id, p.product_id, 7, 999
           FROM orders o, products p
          WHERE o.org_id = $1 AND o.order_no = 'SO-9999' AND p.org_id = $1 AND p.name = $2`,
        [b.orgId, B_PRODUCT],
      );
      await db.query("COMMIT");
    });
    return { a, b };
  })());
}
