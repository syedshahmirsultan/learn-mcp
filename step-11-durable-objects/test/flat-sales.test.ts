import { describe, expect, it } from "vitest";
// The owner role: seeding and inspecting need rights the connector role does not have.
import { withOwnerDb } from "./owner-db";

// Migration 0001 on the test run's own database: the flat spreadsheet is there,
// with the problems the next migrations fix.
describe("staging.flat_sales (migration 0001)", () => {
  it("holds a year of sales, one row per order line", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT count(*)::int AS lines, count(DISTINCT order_no)::int AS orders,
                       min(order_date) AS first, max(order_date) AS last
                  FROM staging.flat_sales WHERE org_id = 'demo'`),
    );
    expect(rows[0]).toEqual({ lines: 243, orders: 119, first: "2025-01-03", last: "2025-12-26" });
  });

  it("has a few cells with several products (breaks 1NF)", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT product_name, quantity FROM staging.flat_sales WHERE org_id = 'demo' AND product_name LIKE '%,%'`),
    );
    expect(rows).toHaveLength(4);
    for (const r of rows) {
      // Each list cell has as many quantities as products.
      expect(r.quantity.split(",").length).toBe(r.product_name.split(",").length);
    }
  });

  it("already shows an update anomaly: one customer with two cities", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(`SELECT customer_email FROM staging.flat_sales WHERE org_id = 'demo'
                 GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1`),
    );
    expect(rows).toEqual([{ customer_email: "ayesha@khanstationers.pk" }]);
  });

  it("can't store a product without a sale (insert anomaly)", async () => {
    await expect(
      withOwnerDb((db) =>
        db.query(`INSERT INTO staging.flat_sales (product_name, product_category, unit_price)
                  VALUES ('Barcode Scanner', 'Electronics', '9500.00')`),
      ),
    ).rejects.toThrow(/order_no/);
  });

  it("is recorded in schema_migrations", async () => {
    const { rows } = await withOwnerDb((db) => db.query("SELECT version, name FROM public.schema_migrations"));
    expect(rows).toContainEqual({ version: 1, name: "flat_sales" });
  });
});
