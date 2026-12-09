/**
 * The migration runner: applies the numbered SQL files in db/migrations/ in
 * order, once each, and records which ones ran in the table schema_migrations.
 *
 * Used by `npm run db:migrate` (scripts/migrate.ts) and by the tests, which
 * migrate their own empty database from the first file (vitest.config.ts).
 * It runs in Node, never in the Worker.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

/** A file like 0001_flat_sales.sql: a 4-digit version, then a name. */
const FILE_PATTERN = /^(\d{4})_([a-z0-9_]+)\.sql$/;

/**
 * Any fixed number works: pg_advisory_lock makes a second runner wait until
 * the first finishes, so two runs can never apply the same file twice.
 */
const LOCK_ID = 5_050_505;

export interface MigrationFile {
  version: number;
  name: string;
  file: string;
  sql: string;
  checksum: string;
}

export interface MigrateResult {
  applied: MigrationFile[];
  alreadyApplied: number;
}

/** Reads and checks db/migrations/*.sql, sorted by version. */
export async function readMigrations(dir: string): Promise<MigrationFile[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const migrations: MigrationFile[] = [];
  for (const file of files) {
    const match = FILE_PATTERN.exec(file);
    if (!match) {
      throw new Error(`${file}: migration files must be named like 0001_short_name.sql`);
    }
    // Windows checkouts may turn \n into \r\n. Hash the LF form so the same
    // file has the same checksum on every machine.
    const sql = (await readFile(join(dir, file), "utf8")).replace(/\r\n/g, "\n");
    const version = Number(match[1]);
    if (migrations.some((m) => m.version === version)) {
      throw new Error(`${file}: version ${match[1]} is used by two files`);
    }
    migrations.push({ version, name: match[2], file, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  return migrations;
}

/**
 * Applies every migration that hasn't run yet, each in its own transaction.
 * If a file fails, its transaction is rolled back (nothing half-applied), the
 * run stops and the error names the file.
 */
export async function migrate(
  connectionString: string,
  dir: string,
  log: (line: string) => void = () => {},
): Promise<MigrateResult> {
  const migrations = await readMigrations(dir);
  const client = new pg.Client({ connectionString });
  client.on("error", (err) => log(`connection error: ${err.message}`));
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    // The runner's own bookkeeping table. version is its primary key, so the
    // same migration can never be recorded twice.
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        version    integer     PRIMARY KEY,
        name       text        NOT NULL,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ version: number; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM public.schema_migrations ORDER BY version",
    );

    // A migration that already ran must never change: other databases (your
    // dev branch, step-05, the tests) ran the old text, so editing it would
    // make them differ. Write a new numbered file instead.
    for (const row of rows) {
      const file = migrations.find((m) => m.version === row.version);
      if (!file) {
        throw new Error(`Version ${row.version} (${row.name}) was applied here but its file is missing.`);
      }
      if (file.checksum !== row.checksum) {
        throw new Error(`${file.file} was edited after it was applied. Revert it and add a new migration instead.`);
      }
    }

    const done = new Set(rows.map((r) => r.version));
    const pending = migrations.filter((m) => !done.has(m.version));
    for (const m of pending) {
      log(`applying ${m.file}`);
      await client.query("BEGIN");
      try {
        // No parameters, so pg sends the whole file at once and Postgres runs
        // every statement in it.
        await client.query(m.sql);
        await client.query("INSERT INTO public.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)", [
          m.version,
          m.name,
          m.checksum,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw new Error(`${m.file} failed and was rolled back: ${(err as Error).message}`);
      }
    }
    return { applied: pending, alreadyApplied: rows.length };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** "user@host/database", without the password, so a log never shows it. */
export function describeTarget(connectionString: string): string {
  const url = new URL(connectionString);
  return `${decodeURIComponent(url.username)}@${url.hostname}${url.pathname}`;
}
