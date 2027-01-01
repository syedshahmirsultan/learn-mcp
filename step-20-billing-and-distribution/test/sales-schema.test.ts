import { describe, expect, it } from "vitest";
import type { Client } from "pg";
// The owner role: seeding and inspecting need rights the connector role does not have.
import { withOwnerDb } from "./owner-db";

/**
 * Runs fn in a transaction that is always rolled back, so tests that write
 * never change the shared test database (test files run side by side).
 */
function rolledBack<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  return withOwnerDb(async (db) => {
    await db.query("BEGIN");
    try {
      return await fn(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

/** Expects the statement to fail with a Postgres error mentioning `pattern`. */
async function refused(db: Client, sql: string, params: unknown[], pattern: RegExp) {
  await db.query("SAVEPOINT attempt");
  await expect(db.query(sql, params)).rejects.toThrow(pattern);
  await db.query("ROLLBACK TO SAVEPOINT attempt");
}

describe("normalized sales schema (migrations 0002 to 0004)", () => {
  it("moves every demo row into the 3NF tables", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT (SELECT count(*) FROM categories  WHERE org_id = 'demo')::int AS categories,
                       (SELECT count(*) FROM customers   WHERE org_id = 'demo')::int AS customers,
                       (SELECT count(*) FROM products    WHERE org_id = 'demo')::int AS products,
                       (SELECT count(*) FROM orders      WHERE org_id = 'demo')::int AS orders,
                       (SELECT count(*) FROM order_items WHERE org_id = 'demo')::int AS order_items`),
    );
    expect(rows[0]).toEqual({ categories: 5, customers: 16, products: 21, orders: 119, order_items: 249 });
  });

  it("keeps the same revenue as the flat spreadsheet, list cells included", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT
         (SELECT sum(unit_price * quantity) FROM order_items WHERE org_id = 'demo') AS normalized,
         (SELECT sum(btrim(p)::numeric * btrim(q)::int)
            FROM staging.flat_sales f,
                 unnest(string_to_array(f.unit_price, ','), string_to_array(f.quantity, ',')) AS x(p, q)
           WHERE f.org_id = 'demo') AS flat`),
    );
    expect(rows[0].normalized).toBe(rows[0].flat);
  });

  it("stores each customer's city once (Ayesha's latest)", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT city FROM customers WHERE org_id = 'demo' AND email = 'ayesha@khanstationers.pk'`),
    );
    expect(rows).toEqual([{ city: "Islamabad" }]);
  });

  it("keeps the price paid on each line, even after the list price changed", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT p.list_price, array_agg(DISTINCT i.unit_price::text ORDER BY i.unit_price::text) AS paid
                  FROM order_items i
                  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
                 WHERE i.org_id = 'demo' AND p.name = 'Green Tea (100 bags)'
                 GROUP BY p.list_price`),
    );
    expect(rows).toEqual([{ list_price: "730.00", paid: ["680.00", "730.00"] }]);
  });
});

describe("constraints", () => {
  it("refuse bad rows (NOT NULL, CHECK, UNIQUE)", () =>
    rolledBack(async (db) => {
      const customer = "INSERT INTO customers (org_id, name, email, city) VALUES ($1, $2, $3, $4)";
      await refused(db, customer, ["demo", null, "x@y.pk", "Lahore"], /null value in column "name"/);
      await refused(db, customer, ["demo", "X", "not-an-email", "Lahore"], /customers_email_check/);
      await refused(db, customer, ["demo", "Dup", "ayesha@khanstationers.pk", "Lahore"], /customers_org_id_email_key/);
      await refused(
        db,
        `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT 'demo', o.order_id, p.product_id, 0, 100 FROM orders o, products p
          WHERE o.org_id = 'demo' AND p.org_id = 'demo' LIMIT 1`,
        [],
        /order_items_quantity_check/,
      );
      // The same email in ANOTHER company is a different customer: allowed.
      await db.query(customer, ["org_other", "Ayesha Khan", "ayesha@khanstationers.pk", "Lahore"]);
    }));

  it("won't let a row point at another company's row (org_id is in every foreign key)", () =>
    rolledBack(async (db) => {
      const { rows } = await db.query(`SELECT customer_id FROM customers WHERE org_id = 'demo' LIMIT 1`);
      // A company 'org_b' order naming the DEMO company's customer id:
      await refused(
        db,
        `INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ('org_b', 'SO-1', $1, '2025-06-01')`,
        [rows[0].customer_id],
        /orders_org_id_customer_id_fkey/,
      );
    }));
});

describe("copy_demo_sales (the seed script)", () => {
  it("copies the demo data into another company, once", () =>
    rolledBack(async (db) => {
      const first = await db.query("SELECT * FROM copy_demo_sales($1)", ["org_mine"]);
      const again = await db.query("SELECT * FROM copy_demo_sales($1)", ["org_mine"]);
      const expected = { customers: "16", products: "21", orders: "119", order_items: "249", flat_rows: "243" };
      expect(first.rows[0]).toEqual(expected);
      expect(again.rows[0]).toEqual(expected);

      // Same revenue, and every copied line points at the copy's own rows.
      const { rows } = await db.query(`
        SELECT sum(i.unit_price * i.quantity) AS revenue,
               count(*) FILTER (WHERE o.org_id <> i.org_id OR p.org_id <> i.org_id) AS foreign_links
          FROM order_items i
          JOIN orders o   ON o.org_id = i.org_id AND o.order_id = i.order_id
          JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
         WHERE i.org_id = 'org_mine'`);
      expect(rows[0]).toEqual({ revenue: "1127970.00", foreign_links: "0" });
    }));

  it("refuses to copy onto the demo company itself", () =>
    rolledBack((db) => refused(db, "SELECT * FROM copy_demo_sales($1)", ["demo"], /your own company id/)));
});
