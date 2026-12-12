/**
 * npm run db:migrate:all          -> every tenant database on your dev branch (.env.dev)
 * npm run db:migrate:all:step-11  -> every tenant database on step-11       (.env.step-11)
 *
 * Runs the SAME numbered migrations (db/migrations) on the shared database
 * first, then on every dedicated database, so all tenant databases always
 * have the same schema and tools never need to know which one they use.
 *
 * Which databases: every one listed in scripts/tenant-databases.ts, plus a
 * check that every binding the tenants table points at is on that list and
 * has an owner URL. A company routed to a database this script can't
 * migrate stops the run before anything is applied.
 *
 * Each database is migrated in its own run with its own advisory lock and
 * bookkeeping table. If one fails, the ones before it stay migrated (their
 * migrations are complete, one transaction per file), the run stops, and
 * running it again carries on where it stopped.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { describeTarget, migrate } from "../db/migrate.ts";
import { ALL, DEDICATED, SHARED, ownerUrlFor } from "./tenant-databases.ts";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");

const sharedUrl = ownerUrlFor(SHARED);
if (!sharedUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
const missing = DEDICATED.filter((d) => !ownerUrlFor(d)).map((d) => `MIGRATION_DATABASE_URL_${d.binding}`);
if (missing.length) {
  console.error(`Missing owner URLs for dedicated databases: ${missing.join(", ")} (see .env.example).`);
  process.exit(1);
}

let failed = false;
for (const db of ALL) {
  const url = ownerUrlFor(db)!;
  console.log(`Migrating ${db.binding}: ${describeTarget(url)}`);
  try {
    const { applied, alreadyApplied } = await migrate(url, dir, (line) => console.log(`  ${line}`));
    console.log(`  done: ${applied.length} applied, ${alreadyApplied} already applied before.`);
  } catch (err) {
    console.error(`  stopped: ${(err as Error).message}`);
    failed = true;
    break;
  }
  // After the shared database is up to date, check the tenants table only
  // routes companies to databases this script knows about.
  if (db === SHARED) {
    const unknown = await unknownBindings(url, new Set(DEDICATED.map((d) => d.binding)));
    if (unknown.length) {
      console.error(`  stopped: the tenants table routes companies to ${unknown.join(", ")}, which scripts/tenant-databases.ts doesn't list.`);
      failed = true;
      break;
    }
  }
}
process.exit(failed ? 1 : 0);

async function unknownBindings(ownerUrl: string, known: Set<string>): Promise<string[]> {
  const client = new pg.Client({ connectionString: ownerUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    // The owner role bypasses row-level security, so this sees every company.
    const { rows } = await client.query<{ db_binding: string }>(
      "SELECT DISTINCT db_binding FROM tenants WHERE tier = 'dedicated'",
    );
    return rows.map((r) => r.db_binding).filter((b) => !known.has(b));
  } finally {
    await client.end().catch(() => {});
  }
}
