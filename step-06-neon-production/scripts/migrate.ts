/**
 * npm run db:migrate          -> your dev branch    (reads .env.dev)
 * npm run db:migrate:step-06  -> the step-06 branch (reads .env.step-06)
 *
 * Both files are git-ignored and hold MIGRATION_DATABASE_URL: Neon's DIRECT
 * (not -pooler) connection string for that branch. Migrations need a direct
 * session (one transaction per file, an advisory lock), and the owner role,
 * because they create tables. The Worker never sees this string.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describeTarget, migrate } from "../db/migrate.ts";

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set. Copy .env.example to .env.dev (or .env.step-06) and fill it in.");
  process.exit(1);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
console.log(`Migrating ${describeTarget(url)}`);
try {
  const { applied, alreadyApplied } = await migrate(url, dir, (line) => console.log(`  ${line}`));
  console.log(`Done: ${applied.length} applied, ${alreadyApplied} already applied before.`);
} catch (err) {
  console.error(`Migration stopped: ${(err as Error).message}`);
  process.exit(1);
}
