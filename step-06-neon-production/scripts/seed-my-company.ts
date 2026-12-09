/**
 * npm run db:seed-my-company -- --org <your company id>          (dev branch, .env.dev)
 * npm run db:seed-my-company:step-06 -- --org <your company id>  (step-06, .env.step-06)
 *
 * Copies the demo company's sales into YOUR company, so your signed-in
 * account sees data in the tools. Your company id is the orgId that the
 * whoami tool shows (from step 06's own sign-in database, not step 05's).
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
  // Like the Worker's forTenant: one transaction, with the company it writes
  // set by set_config(..., true), so the new rows pass the row-level security
  // policies' WITH CHECK (migration 0007). Copying is the one job that must
  // also READ another company ('demo'), which only works because the owner
  // role on Neon has BYPASSRLS; that's why it runs here, as the owner, from
  // your machine, and never in the Worker.
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [values.org]);
  const { rows } = await db.query("SELECT * FROM copy_demo_sales($1)", [values.org]);
  await db.query("COMMIT");
  console.log("Your company now has:");
  console.table(rows);
} catch (err) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(`Seed failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}
