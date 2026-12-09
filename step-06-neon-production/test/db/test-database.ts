/**
 * The test run's own Postgres database, made fresh for every `npm test`.
 *
 * Runs in Node, from vitest.config.ts, before the Workers runtime starts. Two
 * ways, both real Postgres (never a mock, which can't catch a wrong query):
 *
 * - Default: a new Neon branch "test-run-<time>" in your project, with a new,
 *   EMPTY database on it, so the migrations are tested from 0001. Needs
 *   NEON_API_KEY and NEON_PROJECT_ID in .env.test. Deleted when the run ends;
 *   if a run crashes, the next run deletes test-run branches over an hour old.
 * - TEST_DATABASE_URL set (in .env.test or the shell): any Postgres you own,
 *   e.g. a local one. Its URL is an admin connection; we create a database
 *   "learn_mcp_test_<time>" there and drop it at the end.
 */
import pg from "pg";
import { migrate } from "../../db/migrate.ts";
import { setAppRolePassword } from "../../db/app-role.ts";

const NEON_API = "https://console.neon.tech/api/v2";
const TEST_DB_NAME = "learn_mcp_test";
const BRANCH_PREFIX = "test-run-";

export interface TestDatabase {
  /** The OWNER role's connection string: tests use it to seed and inspect (TEST_OWNER_DATABASE_URL). */
  url: string;
  /** The CONNECTOR role (stockroom_app): the Worker under test's HYPERDRIVE binding, as in production. */
  appUrl: string;
  /** Saved in process.env so test/db/global-setup.ts can clean up. */
  cleanup: Cleanup;
}

export type Cleanup =
  | { kind: "neon"; projectId: string; branchId: string }
  | { kind: "local"; adminUrl: string; database: string };

export const CLEANUP_ENV = "LEARN_MCP_TEST_DB_CLEANUP";

export async function createTestDatabase(migrationsDir: string): Promise<TestDatabase> {
  const db: Omit<TestDatabase, "appUrl"> = process.env.TEST_DATABASE_URL ? await createLocal(process.env.TEST_DATABASE_URL) : await createNeon();
  // Bring the empty database up to date exactly as db:migrate would.
  await migrate(db.url, migrationsDir);
  // Migration 0006 made the connector role; give it a password for this run.
  const appUrl = await setAppRolePassword(db.url);
  return { ...db, appUrl };
}

export async function dropTestDatabase(cleanup: Cleanup): Promise<void> {
  if (cleanup.kind === "neon") {
    await neon(process.env.NEON_API_KEY!, "DELETE", `/projects/${cleanup.projectId}/branches/${cleanup.branchId}`);
  } else {
    await withAdmin(cleanup.adminUrl, (c) => c.query(`DROP DATABASE IF EXISTS "${cleanup.database}" WITH (FORCE)`));
  }
}

// ---- Local Postgres --------------------------------------------------------

async function createLocal(adminUrl: string): Promise<Omit<TestDatabase, "appUrl">> {
  const database = `learn_mcp_test_${Date.now()}`;
  await withAdmin(adminUrl, (c) => c.query(`CREATE DATABASE "${database}"`));
  const url = new URL(adminUrl);
  url.pathname = `/${database}`;
  return { url: url.toString(), cleanup: { kind: "local", adminUrl, database } };
}

async function withAdmin<T>(adminUrl: string, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

// ---- Neon branch -----------------------------------------------------------

async function createNeon(): Promise<Omit<TestDatabase, "appUrl">> {
  const apiKey = process.env.NEON_API_KEY;
  const projectId = process.env.NEON_PROJECT_ID;
  if (!apiKey || !projectId) {
    throw new Error(
      "The tests need their own Postgres database. Put NEON_API_KEY and NEON_PROJECT_ID in .env.test " +
        "(see .env.example), or set TEST_DATABASE_URL to a Postgres you own.",
    );
  }

  await deleteStaleBranches(apiKey, projectId);

  // A new branch from the project's default branch, with its own compute.
  const created = await neon<{ branch: { id: string }; roles: { name: string; protected?: boolean }[] }>(
    apiKey,
    "POST",
    `/projects/${projectId}/branches`,
    { branch: { name: `${BRANCH_PREFIX}${new Date().toISOString().replace(/[:.]/g, "-")}` }, endpoints: [{ type: "read_write" }] },
  );
  const branchId = created.branch.id;
  try {
    // The project's owner role (usually neondb_owner) owns the new database.
    const owner = created.roles.find((r) => !r.protected)?.name;
    if (!owner) throw new Error("No owner role on the new test branch");

    // An EMPTY database, so every migration runs from the first file.
    await neon(apiKey, "POST", `/projects/${projectId}/branches/${branchId}/databases`, {
      database: { name: TEST_DB_NAME, owner_name: owner },
    });
    const { uri } = await neon<{ uri: string }>(
      apiKey,
      "GET",
      `/projects/${projectId}/connection_uri?branch_id=${branchId}&database_name=${TEST_DB_NAME}&role_name=${owner}&pooled=false`,
    );
    return { url: uri, cleanup: { kind: "neon", projectId, branchId } };
  } catch (err) {
    await neon(apiKey, "DELETE", `/projects/${projectId}/branches/${branchId}`).catch(() => {});
    throw err;
  }
}

/** Deletes test-run branches left over by a run that crashed (over 1 hour old). */
async function deleteStaleBranches(apiKey: string, projectId: string): Promise<void> {
  const { branches } = await neon<{ branches: { id: string; name: string; created_at: string }[] }>(
    apiKey,
    "GET",
    `/projects/${projectId}/branches?search=${BRANCH_PREFIX}`,
  );
  const hourAgo = Date.now() - 60 * 60 * 1000;
  for (const b of branches) {
    if (b.name.startsWith(BRANCH_PREFIX) && Date.parse(b.created_at) < hourAgo) {
      await neon(apiKey, "DELETE", `/projects/${projectId}/branches/${b.id}`).catch(() => {});
    }
  }
}

/**
 * One Neon API call. Neon answers 423 (Locked) while an earlier operation on
 * the branch is still running (creating it, starting its compute); the docs
 * say that is always safe to retry, so we wait and retry.
 */
async function neon<T = unknown>(apiKey: string, method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${NEON_API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if ((res.status === 423 || res.status === 503) && attempt < 30) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    if (!res.ok) {
      throw new Error(`Neon API ${method} ${path.split("?")[0]} failed: ${res.status} ${await res.text()}`);
    }
    return (await res.json()) as T;
  }
}
