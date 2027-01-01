/**
 * npm run db:seed-my-company -- --org <your company id>          (dev branch, .env.dev)
 * npm run db:seed-my-company:step-20 -- --org <your company id>  (step-20, .env.step-20)
 *
 * Copies the demo company's sales into YOUR company, so your signed-in
 * account sees data in the tools. Your company id is the orgId that the
 * whoami tool shows (from step 06's own sign-in database, not step 05's).
 * Safe to run again: rows already copied are skipped.
 *
 * Add --recent to move the demo orders forward by whole months, so that "last
 * month" and "last quarter" have sales in them:
 *
 *   npm run db:seed-my-company:step-20 -- --org <your company id> --recent
 *
 * The newest demo order then falls on or just before today. Only the demo
 * orders of THIS company move, never the 'demo' company itself or an order you
 * created. Each date is worked out from the demo's own date, so running it
 * again next month moves them on and never twice. The figures for 2025 in
 * verification/oracle.md no longer fit a company whose dates have moved.
 *
 * It copies into the company's OWN database: the shared one, or, for a
 * dedicated-tier company (the tenants table), its dedicated one. Set the tier
 * first (npm run db:set-tenant:step-20), then seed.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";
import { DEDICATED, SHARED, ownerUrlFor } from "./tenant-databases.ts";

const { values } = parseArgs({ options: { org: { type: "string" }, recent: { type: "boolean", default: false } } });
const sharedUrl = ownerUrlFor(SHARED);
if (!sharedUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
if (!values.org) {
  console.error("Usage: npm run db:seed-my-company -- --org <your company id> [--recent]  (ask the whoami tool for it)");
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
  const moved = values.recent ? await moveToToday(values.org) : null;
  await db.query("COMMIT");
  if (moved) console.log(`Moved ${moved.orders} demo orders forward by ${moved.months} months. They now run from ${moved.first} to ${moved.last}.`);
  console.log("Your company now has:");
  console.table(rows);
} catch (err) {
  await db.query("ROLLBACK").catch(() => {});
  console.error(`Seed failed: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.end();
}

/** Inside the same transaction: if anything fails, neither the copy nor the dates are saved. */
async function moveToToday(org: string) {
  // The most whole months that keep the newest demo order from passing today.
  const { rows } = await db.query<{ months: number }>(
    `SELECT coalesce(max(n), 0)::int AS months
       FROM generate_series(0, 1200) n, (SELECT max(order_date) AS newest FROM orders WHERE org_id = 'demo') d
      WHERE d.newest + make_interval(months => n) <= (now() AT TIME ZONE 'UTC')::date`,
  );
  const { months } = rows[0];
  // Matched by order number AND customer, so an order of your own that happens to share a number stays.
  const changed = await db.query<{ day: string }>(
    `UPDATE orders mine
        SET order_date = (theirs.order_date + make_interval(months => $2))::date
       FROM orders theirs
       JOIN customers tc ON tc.org_id = theirs.org_id AND tc.customer_id = theirs.customer_id,
            customers mc
      WHERE mine.org_id = $1 AND theirs.org_id = 'demo' AND theirs.order_no = mine.order_no
        AND mc.org_id = mine.org_id AND mc.customer_id = mine.customer_id AND mc.email = tc.email
      RETURNING to_char(mine.order_date, 'YYYY-MM-DD') AS day`,
    [org, months],
  );
  const days = changed.rows.map((r) => r.day).sort();
  return { orders: days.length, months, first: days[0], last: days.at(-1) };
}
