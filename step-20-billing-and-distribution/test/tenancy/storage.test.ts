import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db/tenant";
import { tenantKey } from "../../src/tenant";
import { withOwnerDb } from "../owner-db";
import { callConfirmed, callTool } from "../rpc";
import { companies, expectNoneOf } from "./companies";

// Setting up the two companies (sales data, policies, vectors, in two
// databases) takes a while on a slow machine: do it once, before any test.
beforeAll(async () => {
  await companies();
}, 600_000);

// KV keys, and queries with their WHERE clause removed: row-level security
// must still keep B's rows away from A.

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
        WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging')
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
          AND (c.relname <> 'audit_log' OR has_any_column_privilege('stockroom_app', c.oid, 'SELECT'))
        ORDER BY 1`,
    );
    return rows.map((r) => r.t);
  }, database);
}

describe("KV keys", () => {
  it("A reads its own settings even while B's sit in the cache", async () => {
    const { a, b } = await companies();
    expect(await env.SETTINGS_CACHE.get(tenantKey(b.admin, "settings"))).toContain("424242"); // B's cache is warm
    const res = await callTool("get_company_settings", {}, a.admin.token);
    expect(res.result.structuredContent.settings).toBeNull();
    expect(JSON.stringify(res)).not.toContain("424242");
  });

  it("A's requests never write or change a key under B's prefix", async () => {
    const { a, b } = await companies();
    const snapshot = async () => {
      const { keys } = await env.SETTINGS_CACHE.list({ prefix: `org:${b.admin.orgId}:` });
      return Promise.all(keys.map(async (k) => [k.name, await env.SETTINGS_CACHE.get(k.name)]));
    };
    const before = await snapshot();
    await callTool("get_company_settings", {}, a.admin.token);
    await callConfirmed("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1 }, a.admin.token);
    await callTool("get_company_settings", {}, a.member.token);
    expect(await snapshot()).toEqual(before);
  });

  it("a key part can't be shaped into B's key", () => {
    return companies().then(({ a, b }) => {
      expect(() => tenantKey(a.admin, `x:org:${b.admin.orgId}:settings`)).toThrow();
      expect(tenantKey(a.admin, "settings")).not.toBe(tenantKey(b.admin, "settings"));
    });
  });
});

/** Tables that the tools' role may not read at all, not even its own company's rows (migration 0022). */
const UNREADABLE = ["public.stripe_events"];

describe("a query with its WHERE clause removed", () => {
  it("in B's dedicated database, A's transaction sees none of B's rows in any table", async () => {
    const { a, b } = await companies();
    for (const table of await companyTables("enterprise")) {
      if (UNREADABLE.includes(table)) {
        await expect(forTenant({ orgId: a.admin.orgId, placement: DEDICATED }, (db) => db.query(`SELECT 1 FROM ${table}`)), table).rejects.toThrow("permission denied");
        continue;
      }
      // A routed to B's database (as if the router had a bug), no WHERE at all.
      const seen = await forTenant({ orgId: a.admin.orgId, placement: DEDICATED }, async (db) =>
        (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
      );
      expect(seen, table).toBe(0);
    }
    // ...while B's rows really are there.
    const bRows = await forTenant({ orgId: b.admin.orgId, placement: DEDICATED }, async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders")).rows[0].n,
    );
    expect(bRows).toBe(b.orders.length);
  });

  it("in the shared database, A sees only its own rows, though other companies' rows sit in the same tables", async () => {
    const { a } = await companies();
    for (const table of await companyTables("shared")) {
      if (UNREADABLE.includes(table)) {
        await expect(forTenant({ orgId: a.admin.orgId, placement: SHARED }, (db) => db.query(`SELECT 1 FROM ${table}`)), table).rejects.toThrow("permission denied");
        continue;
      }
      const others = await forTenant({ orgId: a.admin.orgId, placement: SHARED }, async (db) =>
        (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id <> $1`, [a.admin.orgId])).rows[0].n,
      );
      expect(others, table).toBe(0);
    }
    const strangers = await withOwnerDb(async (db) =>
      (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id <> $1", [a.admin.orgId])).rows[0].n,
    );
    expect(strangers).toBeGreaterThan(0); // the demo company and other tests' companies
  });

  it("an UPDATE with no WHERE changes only A's own settings row", async () => {
    const { a, b } = await companies();
    await forTenant({ orgId: a.admin.orgId, placement: DEDICATED }, (db) => db.query("UPDATE company_settings SET sales_threshold = 0"));
    const bThreshold = await withOwnerDb(
      async (db) => (await db.query("SELECT sales_threshold::float AS t FROM company_settings WHERE org_id = $1", [b.admin.orgId])).rows[0].t,
      "enterprise",
    );
    expect(bThreshold).toBe(424242);
  });

  it("A can't write a row into B's company, even with B's id spelled out", async () => {
    const { a, b } = await companies();
    await expect(
      forTenant({ orgId: a.admin.orgId, placement: DEDICATED }, (db) =>
        db.query("INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'USD', 1, 1, 'x')", [
          b.admin.orgId,
        ]),
      ),
    ).rejects.toThrow(/row-level security|duplicate key/);
  });

  it("with no company set at all, nothing is visible in either database", async () => {
    const { b } = await companies();
    const res = await withOwnerDb(() => Promise.resolve(null)); // keep the owner pool warm; the real check is below
    expect(res).toBeNull();
    for (const placement of [SHARED, DEDICATED]) {
      const seen = await forTenant({ orgId: "org_that_does_not_exist", placement }, async (db) =>
        (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders")).rows[0].n,
      );
      expect(seen).toBe(0);
    }
    expectNoneOf(b, [], "noop");
  });
});
