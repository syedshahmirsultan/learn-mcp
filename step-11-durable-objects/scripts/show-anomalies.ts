/**
 * npm run db:anomalies
 *
 * Shows, on your DEV branch (.env.dev), the three anomalies a flat table
 * invites: update, insert and delete. Everything runs inside ONE transaction
 * that is rolled back at the end, so staging.flat_sales is left exactly as
 * migration 0001 made it. The SQL is also in db/demos/flat-sales-anomalies.sql
 * if you'd rather paste it into the Neon SQL Editor.
 */
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set. Put your dev branch's direct string in .env.dev.");
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("connection error:", err.message));

async function show(title: string, sql: string, params: unknown[] = []) {
  console.log(`\n${title}\n  ${sql.trim().replace(/\s+/g, " ")}`);
  const { rows, rowCount, command } = await db.query(sql, params);
  if (command === "SELECT") console.table(rows);
  else console.log(`  -> ${command} ${rowCount} row(s)`);
}

await db.connect();
console.log(`Showing anomalies on ${describeTarget(url)} (changes are rolled back)`);
try {
  await db.query("BEGIN");
  // Row-level security (migration 0007): these demos read the demo company.
  await db.query("SELECT set_config('app.tenant_id', 'demo', true)");

  console.log("\n=== 1. UPDATE ANOMALY: one fact, many rows, so rows can disagree ===");
  await show(
    "Already in the data: Ayesha Khan moved to Islamabad, but only some of her rows were changed.",
    `SELECT customer_email, array_agg(DISTINCT customer_city) AS cities, count(*) AS rows
       FROM staging.flat_sales
      GROUP BY customer_email
     HAVING count(DISTINCT customer_city) > 1`,
  );
  await show(
    "Make it happen: Bilal Ahmed moves to Hyderabad, and we update only his latest order's rows.",
    `UPDATE staging.flat_sales SET customer_city = 'Hyderabad'
      WHERE order_no = (SELECT max(order_no) FROM staging.flat_sales WHERE customer_email = 'bilal@ahmedtraders.pk')`,
  );
  await show(
    "Now the table gives two answers to 'where is Bilal?':",
    `SELECT customer_city, count(*) AS rows FROM staging.flat_sales
      WHERE customer_email = 'bilal@ahmedtraders.pk' GROUP BY customer_city`,
  );

  console.log("\n=== 2. INSERT ANOMALY: a fact can't be stored until something else happens ===");
  console.log("\nWe start selling a Barcode Scanner (Electronics, 9500). Nobody has bought one yet:");
  await db.query("SAVEPOINT before_insert");
  try {
    await show(
      "Record the new product on its own:",
      `INSERT INTO staging.flat_sales (product_name, product_category, unit_price)
       VALUES ('Barcode Scanner', 'Electronics', '9500.00')`,
    );
  } catch (err) {
    console.log(`  -> refused: ${(err as Error).message}`);
    await db.query("ROLLBACK TO SAVEPOINT before_insert");
  }
  await show(
    "The only way in is a fake sale, with a made-up order and customer:",
    `INSERT INTO staging.flat_sales (order_no, order_date, customer_name, customer_email,
            product_name, product_category, unit_price, quantity)
     VALUES ('NONE', '2025-12-31', 'No customer', 'none', 'Barcode Scanner', 'Electronics', '9500.00', '0')`,
  );
  await show(
    "...which now pollutes every count: the fake customer and order are counted as real.",
    `SELECT count(DISTINCT customer_email) AS customers, count(DISTINCT order_no) AS orders
       FROM staging.flat_sales`,
  );

  console.log("\n=== 3. DELETE ANOMALY: deleting one fact deletes others with it ===");
  await show(
    "Before: the only Thermal Label Printer ever sold, to Imran Shah, our only customer in Gilgit.",
    `SELECT order_no, customer_name, customer_city, product_name, product_category, unit_price
       FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer'`,
  );
  await show(
    "Imran cancels the order, so we delete its rows:",
    `DELETE FROM staging.flat_sales
      WHERE order_no = (SELECT order_no FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer')`,
  );
  await show(
    "After: the product's price and category, and Imran's email and city, are gone too.",
    `SELECT
       (SELECT count(*) FROM staging.flat_sales WHERE product_name = 'Thermal Label Printer') AS printer_rows,
       (SELECT count(*) FROM staging.flat_sales WHERE customer_email = 'imran@shahpharmacy.pk') AS imran_rows`,
  );
} finally {
  await db.query("ROLLBACK").catch(() => {});
  await db.end();
  console.log("\nRolled back: staging.flat_sales is unchanged.");
}
