/**
 * npm run db:seed-my-company -- --org <your company id>          (dev branch, .env.dev)
 * npm run db:seed-my-company:step-10 -- --org <your company id>  (step-10, .env.step-10)
 *
 * Copies the demo company's sales into YOUR company, so your signed-in
 * account sees data in the tools. Your company id is the orgId that the
 * whoami tool shows (from step 06's own sign-in database, not step 05's).
 * Safe to run again: rows already copied are skipped.
 *
 * It copies into the company's OWN database: the shared one, or, for a
 * dedicated-tier company (the tenants table), its dedicated one. Set the tier
 * first (npm run db:set-tenant:step-10), then seed.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";
import { DEDICATED, SHARED, ownerUrlFor } from "./tenant-databases.ts";

const { values } = parseArgs({ options: { org: { type: "string" } } });
const sharedUrl = ownerUrlFor(SHARED);
if (!sharedUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
if (!values.org) {
  console.error("Usage: npm run db:seed-my-company -- --org <your company id>  (ask the whoami tool for it)");
  process.exit(1);
}

// Which database is this company's? (The owner role reads the tenants table.)
const catalog = new pg.Client({ connectionString: sharedUrl });
catalog.on("error", () => {});
await catalog.connect();
const placement = (
  await catalog.query<{ tier: string; db_binding: string | null }>("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [values.org])
).rows[0];
await catalog.end();
const target = placement?.tier === "dedicated" ? DEDICATED.find((d) => d.binding === placement.db_binding) : SHARED;
const url = target && ownerUrlFor(target);
if (!target || !url) {
  console.error(`Company ${values.org} is routed to ${placement?.db_binding}, which has no owner URL in this env file.`);
  process.exit(1);
}

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();
try {
  console.log(`Copying the demo company's sales into company ${values.org} on ${target.binding}: ${describeTarget(url)}`);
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
