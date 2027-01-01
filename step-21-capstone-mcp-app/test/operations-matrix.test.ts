import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { signUpTestUser, type TestUser } from "./auth";
import { COMPANY_TABLES, type CompanyTable } from "./company-tables";
import { withOwnerDb } from "./owner-db";

/**
 * THE DATA MATRIX: a row of company A and a row of company B in every table,
 * read and written as the connector role with company A set, and no WHERE
 * org_id. leak-gaps.test.ts checks that each table HAS the right policy; this
 * checks what it does. A new table fails here until it has a row below.
 */

let a: TestUser;
let b: TestUser;

let unique = 1;
const first = (column: string, table: string) => `(SELECT min(${column}) FROM ${table} WHERE org_id = $1)`;
/** One valid new row of `org` in each table. */
const newRow: Record<CompanyTable, (org: TestUser) => [sql: string, params: unknown[]]> = {
  tenants: (o) => ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [o.orgId]],
  company_settings: (o) => ["INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, 'PKR', 'Asia/Karachi', $2)", [o.orgId, o.userId]],
  audit_log: (o) => ["INSERT INTO audit_log (org_id, actor_type, actor, action, result, request_id) VALUES ($1, 'user', $2, 'test', 'ok', 'test')", [o.orgId, o.userId]],
  company_plans: (o) => ["INSERT INTO company_plans (org_id) VALUES ($1)", [o.orgId]],
  checkout_sessions: (o) => ["INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, 'pro')", [`cs_matrix_${++unique}_${crypto.randomUUID()}`, o.orgId, o.userId]],
  stripe_events: (o) => ["INSERT INTO stripe_events (event_id, org_id, type) VALUES ($1, $2, 'test')", [`evt_matrix_${++unique}_${crypto.randomUUID()}`, o.orgId]],
  categories: (o) => ["INSERT INTO categories (org_id, name) VALUES ($1, $2)", [o.orgId, `Matrix ${++unique}`]],
  suppliers: (o) => ["INSERT INTO suppliers (org_id, name) VALUES ($1, $2)", [o.orgId, `Matrix ${++unique}`]],
  products: (o) => ["INSERT INTO products (org_id, name, unit) VALUES ($1, $2, 'piece')", [o.orgId, `Matrix ${++unique}`]],
  // These belong to the company's first supplier, product or order, made above.
  supplier_products: (o) => [`INSERT INTO supplier_products (org_id, supplier_id, product_id) VALUES ($1, ${first("supplier_id", "suppliers")}, ${first("product_id", "products")})`, [o.orgId]],
  purchase_order_counters: (o) => ["INSERT INTO purchase_order_counters (org_id, last_number) VALUES ($1, 1001)", [o.orgId]],
  purchase_orders: (o) => [`INSERT INTO purchase_orders (org_id, po_number, supplier_id, created_by) VALUES ($1, $2, ${first("supplier_id", "suppliers")}, $3)`, [o.orgId, 1000 + ++unique, o.userId]],
  purchase_order_lines: (o) => [`INSERT INTO purchase_order_lines (org_id, po_number, product_id, line_no, quantity) VALUES ($1, ${first("po_number", "purchase_orders")}, ${first("product_id", "products")}, 1, 1)`, [o.orgId]],
  stock_movements: (o) => [`INSERT INTO stock_movements (org_id, product_id, quantity, reason, created_by) VALUES ($1, ${first("product_id", "products")}, 1, 'received', $2)`, [o.orgId, o.userId]],
};

beforeAll(async () => {
  // On Free, so neither has a row in company_plans yet: newRow adds one.
  [a, b] = await Promise.all([signUpTestUser("Matrix A", "free"), signUpTestUser("Matrix B", "free")]);
  await withOwnerDb(async (db) => {
    for (const org of [a, b]) for (const table of COMPANY_TABLES) await db.query(...newRow[table](org));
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
const UNREADABLE: readonly CompanyTable[] = ["audit_log", "stripe_events"];
const READABLE = COMPANY_TABLES.filter((t) => !UNREADABLE.includes(t));
/** Only the owner role adds a company to `tenants`, and only the webhook changes a plan (test/billing-webhook.test.ts). */
const NOT_WRITABLE: readonly CompanyTable[] = ["tenants", "company_plans", "stripe_events"];
const WRITABLE = COMPANY_TABLES.filter((t) => !NOT_WRITABLE.includes(t));

describe("every company table, as company A", () => {
  it("every table with an org_id in the database is on the list", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ name: string }>(
        `SELECT c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_attribute col ON col.attrelid = c.oid AND col.attname = 'org_id' AND NOT col.attisdropped
          WHERE c.relkind IN ('r', 'p') AND n.nspname = 'public'`,
      ),
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...COMPANY_TABLES].sort());
  });

  it("no table is without an org_id, except the migration runner's own", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query<{ name: string }>(
        `SELECT n.nspname || '.' || c.relname AS name
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%'
            AND NOT EXISTS (SELECT 1 FROM pg_attribute x WHERE x.attrelid = c.oid AND x.attname = 'org_id' AND NOT x.attisdropped)`,
      ),
    );
    expect(rows.map((r) => r.name)).toEqual(["public.schema_migrations"]);
  });

  it.each(READABLE)("%s: A sees its own row and not B's", async (table) => {
    await asCompanyA(async (db) => {
      const { rows } = await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`);
      expect(rows).toEqual([{ org_id: a.orgId }]);
    });
  });

  it.each(UNREADABLE)("%s: nobody reads it through the server", async (table) => {
    await asCompanyA(async (db) => {
      await expect(db.query(`SELECT org_id FROM ${table}`)).rejects.toThrow(/permission denied/);
    });
  });

  it.each(WRITABLE)("%s: A can add a row of its own, but not one for B", async (table) => {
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

  it.each(NOT_WRITABLE)("%s: the server can't add a row at all", async (table) => {
    await asCompanyA(async (db) => {
      await expect(db.query(...newRow[table](a))).rejects.toThrow(/permission denied/);
    });
  });

  it("an UPDATE with no WHERE changes A's row only", async () => {
    await asCompanyA(async (db) => {
      expect((await db.query("UPDATE company_settings SET currency = 'USD'")).rowCount).toBe(1);
    });
  });

  it("a DELETE or UPDATE that names B's rows reaches none", async () => {
    await asCompanyA(async (db) => {
      expect((await db.query("DELETE FROM purchase_order_lines WHERE org_id = $1", [b.orgId])).rowCount).toBe(0);
      for (const table of ["products", "suppliers", "supplier_products", "purchase_orders"]) expect((await db.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [b.orgId])).rowCount, table).toBe(0);
    });
  });

  it("with no company set, every table is empty", async () => {
    await withDb(env.HYPERDRIVE.connectionString, async (db) => {
      for (const table of READABLE) expect((await db.query(`SELECT 1 FROM ${table}`)).rowCount, table).toBe(0);
    });
  });
});
