import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { signUpTestUser, type TestUser } from "./auth";
import { OPERATIONS_TABLES, SALES_TABLES, type OperationsTable } from "./company-tables";
import { withOwnerDb } from "./owner-db";

/**
 * The data matrix (data-matrix.test.ts) for the tables behind the sales: a
 * row of company A and a row of company B in each, read and written as the
 * connector role with company A set, and no WHERE org_id. leak-gaps.test.ts
 * checks that each table HAS the right policy; this checks what it does.
 */

let a: TestUser;
let b: TestUser;
/** Each company's import, for the rows that point at it. */
const importOf = new Map<string, string>();

let unique = 1;
/** One valid new row of `org` in each table. */
const newRow: Record<OperationsTable, (org: TestUser) => [sql: string, params: unknown[]]> = {
  tenants: (o) => ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [o.orgId]],
  company_settings: (o) => ["INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 1, 0, $2)", [o.orgId, o.userId]],
  company_playbook: (o) => ["INSERT INTO company_playbook (org_id, updated_by) VALUES ($1, $2)", [o.orgId, o.userId]],
  imports: (o) => [
    "INSERT INTO imports (org_id, created_by, file_hash, total_rows) VALUES ($1, $2, $3, 1) RETURNING import_id",
    [o.orgId, o.userId, (++unique).toString(16).padStart(64, "0")],
  ],
  import_rows: (o) => ["INSERT INTO import_rows (org_id, import_id, row_number, reason) VALUES ($1, $2, $3, 'Test')", [o.orgId, importOf.get(o.orgId), ++unique]],
  sales_reports: (o) => ["INSERT INTO sales_reports (org_id, report_id, started_by, year) VALUES ($1, gen_random_uuid(), $2, 2025)", [o.orgId, o.userId]],
  event_outbox: (o) => [
    "INSERT INTO event_outbox (org_id, seq, name, dedupe_key, data, user_id, request_id) VALUES ($1, $2, 'order.created', $3, '{}', $4, 'test')",
    [o.orgId, ++unique, `key-${unique}`, o.userId],
  ],
  company_plans: (o) => ["INSERT INTO company_plans (org_id) VALUES ($1)", [o.orgId]],
  checkout_sessions: (o) => ["INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, 'pro')", [`cs_test_${++unique}`, o.orgId, o.userId]],
  stripe_events: (o) => ["INSERT INTO stripe_events (event_id, org_id, type) VALUES ($1, $2, 'test')", [`evt_${++unique}`, o.orgId]],
  audit_log: (o) => ["INSERT INTO audit_log (org_id, actor_type, actor, action, result, request_id) VALUES ($1, 'user', $2, 'test', 'ok', 'test')", [o.orgId, o.userId]],
};

beforeAll(async () => {
  // On Free, so neither has a row in company_plans yet: newRow adds one.
  [a, b] = await Promise.all([signUpTestUser("Operations A", "free"), signUpTestUser("Operations B", "free")]);
  await withOwnerDb(async (db) => {
    for (const org of [a, b]) {
      for (const table of OPERATIONS_TABLES) {
        const { rows } = await db.query(...newRow[table](org));
        if (table === "imports") importOf.set(org.orgId, rows[0].import_id);
      }
    }
  });
}, 600_000);

class RollBack extends Error {}
/** Runs `fn` with company A set, as the server would, and undoes everything after. */
async function asCompanyA(fn: (db: Client) => Promise<void>): Promise<void> {
  await forTenant({ orgId: a.orgId, placement: { tier: "shared" } }, async (db) => {
    await fn(db);
    throw new RollBack();
  }).catch((err) => {
    if (!(err instanceof RollBack)) throw err;
  });
}

/** The server may only add to the audit log: it can't read it, not even its own rows. Stripe's events are the webhook's. */
const READABLE = OPERATIONS_TABLES.filter((t) => t !== "audit_log" && t !== "stripe_events");
/** Tables the server may add rows to. Only the owner role adds a company to `tenants`, and only the webhook changes a plan (test/billing-webhook.test.ts). */
const WRITABLE = OPERATIONS_TABLES.filter((t) => !["tenants", "company_plans", "stripe_events"].includes(t));

describe("operations matrix: every other company table, as company A", () => {
  it("every company table in the database is on one of the two lists", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ name: string }>(
        `SELECT CASE n.nspname WHEN 'public' THEN '' ELSE n.nspname || '.' END || c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute col ON col.attrelid = c.oid AND col.attname = 'org_id' AND NOT col.attisdropped
          WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')`,
      ),
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...SALES_TABLES, ...OPERATIONS_TABLES].sort());
  });

  it.each(READABLE)("%s: A sees its own row and not B's", async (table) => {
    await asCompanyA(async (db) => {
      const { rows } = await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`);
      expect(rows).toEqual([{ org_id: a.orgId }]);
    });
  });

  it("audit_log: nobody reads it through the server", async () => {
    await asCompanyA(async (db) => {
      await expect(db.query("SELECT org_id FROM audit_log")).rejects.toThrow(/permission denied/);
    });
  });

  it.each(WRITABLE)("%s: A can add a row of its own kind, but not one for B", async (table) => {
    await asCompanyA(async (db) => {
      await db.query("SAVEPOINT attempt");
      await expect(db.query(...newRow[table](b))).rejects.toThrow(/row-level security policy/);
      await db.query("ROLLBACK TO SAVEPOINT attempt");
      // The control: the same statement for A is refused for no such reason, so
      // it was the company that stopped it. (A second settings row is a duplicate.)
      const own = await db.query(...newRow[table](a)).then(() => "saved", (err: Error) => err.message);
      expect(own).toMatch(/^saved$|duplicate key/);
    });
  });

  it("an UPDATE with no WHERE changes A's row only", async () => {
    await asCompanyA(async (db) => {
      for (const set of ["company_settings SET sales_threshold = 1", "company_playbook SET updated_by = 'x'", "imports SET status = 'queued'", "sales_reports SET pages_done = 0"]) {
        expect((await db.query(`UPDATE ${set}`)).rowCount, set).toBe(1);
      }
    });
  });

  it("with no company set, every table is empty", async () => {
    await withDb(env.HYPERDRIVE.connectionString, async (db) => {
      for (const table of READABLE) expect((await db.query(`SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
    });
  });
});
