/**
 * npm run db:seed-my-company -- --org <your company id>          (dev branch, .env.dev)
 * npm run db:seed-my-company:step-05 -- --org <your company id>  (step-05, .env.step-05)
 *
 * Copies the demo company's sales into YOUR company, so your signed-in
 * account sees data in the tools. Your company id is the orgId that the
 * whoami tool shows (from step 05's own sign-in database, not step 04's).
 * Safe to run again: rows already copied are skipped.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";

const { values } = parseArgs({ options: { org: { type: "string" } } });
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
if (!values.org) {
  console.error("Usage: npm run db:seed-my-company -- --org <your company id>  (ask the whoami tool for it)");
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();
try {
  console.log(`Copying the demo company's sales into company ${values.org} on ${describeTarget(url)}`);
  // The copy itself is the SQL function copy_demo_sales (migration 0005), so
  // the tests can run exactly the same code. The org id is a parameter, never
  // pasted into the SQL text.
  const { rows } = await db.query("SELECT * FROM copy_demo_sales($1)", [values.org]);
  console.log("Your company now has:");
  console.table(rows);
} catch (err) {
  console.error(`Seed failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
