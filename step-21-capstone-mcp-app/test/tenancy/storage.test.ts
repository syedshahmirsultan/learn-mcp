import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db/tenant";
import { tenantKey } from "../../src/tenant";
import { withOwnerDb } from "../owner-db";
import { companies } from "./companies";

beforeAll(async () => {
  await companies();
}, 600_000);

// Names built from the company, and queries with their WHERE clause removed:
// row-level security must still keep B's rows away from A.

const SHARED = { tier: "shared" } as const;
const DEDICATED = { tier: "dedicated", binding: "HYPERDRIVE_ENTERPRISE_1" } as const;

/**
 * Every table that holds company rows (it has org_id) and that the server may
 * read, read from the catalog so a new table is covered too. The one it may
 * not read at all is the audit log (test/audit-log.test.ts).
 */
async function companyTables(database: "shared" | "enterprise"): Promise<string[]> {
  return withOwnerDb(async (db) => {
    const { rows } = await db.query<{ t: string }>(
      `SELECT n.nspname || '.' || c.relname AS t
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND n.nspname = 'public'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
          AND (c.relname <> 'audit_log' OR has_any_column_privilege('stockroom_app', c.oid, 'SELECT'))
        ORDER BY 1`,
    );
    return rows.map((r) => r.t);
  }, database);
}

describe("names of Durable Objects", () => {
  it("one part can't be shaped into B's name", async () => {
    const { a, b } = await companies();
    expect(() => tenantKey(a.manager, `x:org:${b.manager.orgId}:usage`)).toThrow();
    expect(tenantKey(a.manager, "usage")).not.toBe(tenantKey(b.manager, "usage"));
  });
});

/** Tables that the tools' role may not read at all, not even its own company's rows (migration 0005). */
const UNREADABLE = ["public.stripe_events"];

describe("a query with its WHERE clause removed", () => {
  it("in B's dedicated database, A's transaction sees none of B's rows in any table", async () => {
    const { a, b } = await companies();
    for (const table of await companyTables("enterprise")) {
      if (UNREADABLE.includes(table)) {
        await expect(forTenant({ orgId: a.manager.orgId, placement: DEDICATED }, (db) => db.query(`SELECT 1 FROM ${table}`)), table).rejects.toThrow("permission denied");
        continue;
      }
      // A routed to B's database (as if the router had a bug), no WHERE at all.
      const seen = await forTenant({ orgId: a.manager.orgId, placement: DEDICATED }, async (db) =>
        (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
      );
      expect(seen, table).toBe(0);
    }
    // ...while B's row really is there.
    const bRows = await forTenant({ orgId: b.manager.orgId, placement: DEDICATED }, async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM company_settings")).rows[0].n,
    );
    expect(bRows).toBe(1);
  });

  it("in the shared database, A sees only its own rows, though other companies' rows sit in the same tables", async () => {
    const { a } = await companies();
    for (const table of await companyTables("shared")) {
      if (UNREADABLE.includes(table)) {
        await expect(forTenant({ orgId: a.manager.orgId, placement: SHARED }, (db) => db.query(`SELECT 1 FROM ${table}`)), table).rejects.toThrow("permission denied");
        continue;
      }
      const others = await forTenant({ orgId: a.manager.orgId, placement: SHARED }, async (db) =>
        (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [a.manager.orgId])).rows[0].n,
      );
      expect(others, table).toBe(0);
    }
    const strangers = await withOwnerDb(async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM checkout_sessions WHERE org_id <> $1", [a.manager.orgId])).rows[0].n,
    );
    expect(strangers).toBeGreaterThan(0); // company B, and other tests' companies
  });

  it("an UPDATE with no WHERE changes only A's own settings row", async () => {
    const { a, b } = await companies();
    await forTenant({ orgId: a.manager.orgId, placement: DEDICATED }, (db) => db.query("UPDATE company_settings SET time_zone = 'UTC'"));
    const bZone = await withOwnerDb(
      async (db) => (await db.query("SELECT time_zone AS t FROM company_settings WHERE org_id = $1", [b.manager.orgId])).rows[0].t,
      "enterprise",
    );
    expect(bZone).toBe(b.timeZone);
  });

  it("A can't write a row into B's company, even with B's id spelled out", async () => {
    const { a, b } = await companies();
    await expect(
      forTenant({ orgId: a.manager.orgId, placement: DEDICATED }, (db) =>
        db.query("INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, 'USD', 'UTC', 'x')", [
          b.manager.orgId,
        ]),
      ),
    ).rejects.toThrow(/row-level security|duplicate key/);
  });

  it("for a company that doesn't exist, nothing is visible in either database", async () => {
    await companies();
    for (const placement of [SHARED, DEDICATED]) {
      const seen = await forTenant({ orgId: "org_that_does_not_exist", placement }, async (db) =>
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM company_settings")).rows[0].n,
      );
      expect(seen).toBe(0);
    }
  });
});
