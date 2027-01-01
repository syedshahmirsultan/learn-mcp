import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "../src/db/client";
import { forService, forTenant } from "../src/db/tenant";
import { asService, SERVICE_ROLES, type ServiceName } from "../src/tenant/service";
import { COMPANY_TABLES } from "./company-tables";
import { withOwnerDb } from "./owner-db";
import { twoCompanies } from "./two-companies";

// The Worker's database role (db/migrations). These run through the same
// HYPERDRIVE binding the tools use, so they check the rights the server
// really has, not the owner's.

/** Expects the statement to be refused, then undoes the failed statement so the transaction can go on. */
async function refused(db: Client, sql: string, pattern: RegExp) {
  await db.query("SAVEPOINT attempt");
  await expect(db.query(sql)).rejects.toThrow(pattern);
  await db.query("ROLLBACK TO SAVEPOINT attempt");
}

/** Runs fn in a transaction that is always rolled back, as the connector. */
function rolledBack<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  return withDb(env.HYPERDRIVE.connectionString, async (db) => {
    await db.query("BEGIN");
    try {
      return await fn(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

describe("the connector role (stockroom_app)", () => {
  it("is the role the Worker connects as", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) => db.query("SELECT current_user AS role"));
    expect(rows[0].role).toBe("stockroom_app");
  });

  it("has no BYPASSRLS, so row-level security will apply to it", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user"),
    );
    expect(rows).toEqual([{ rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it("is a member of the service roles only, and inherits nothing, so no one's BYPASSRLS (e.g. neon_superuser)", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query(
        `SELECT DISTINCT r.rolname, r.rolbypassrls, r.rolcanlogin, me.rolinherit AS inherits
           FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles me ON me.oid = m.member
          WHERE me.rolname = current_user ORDER BY r.rolname`,
      ),
    );
    expect(rows).toEqual(Object.values(SERVICE_ROLES).sort().map((rolname) => ({ rolname, rolbypassrls: false, rolcanlogin: false, inherits: false })));
  });

  it("has exactly these rights on each table, and no others", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query<{ table: string; rights: string[] }>(
        `SELECT t AS table,
                array(SELECT p FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p
                       WHERE has_table_privilege(t, p) OR (p IN ('SELECT', 'INSERT', 'UPDATE') AND has_any_column_privilege(t, p))) AS rights
           FROM unnest($1::text[]) AS t`,
        [COMPANY_TABLES],
      ),
    );
    // One table has DELETE: saving a draft order again replaces its lines. Row-level
    // security doesn't cover TRUNCATE, so nobody gets that either.
    expect(Object.fromEntries(rows.map((r) => [r.table, r.rights]))).toEqual({
      tenants: ["SELECT"],
      company_settings: ["SELECT", "INSERT", "UPDATE"],
      audit_log: ["INSERT"],
      company_plans: ["SELECT"],
      checkout_sessions: ["SELECT", "INSERT"],
      stripe_events: [],
      categories: ["SELECT", "INSERT"],
      suppliers: ["SELECT", "INSERT", "UPDATE"],
      products: ["SELECT", "INSERT", "UPDATE"],
      supplier_products: ["SELECT", "INSERT", "UPDATE"],
      purchase_order_counters: ["SELECT", "INSERT", "UPDATE"],
      purchase_orders: ["SELECT", "INSERT", "UPDATE"],
      purchase_order_lines: ["SELECT", "INSERT", "DELETE"],
      stock_movements: ["SELECT", "INSERT"], // append-only
    });
  });

  it("can't change the schema", () =>
    rolledBack(async (db) => {
      await refused(db, "CREATE TABLE public.sneaky (id int)", /permission denied for schema public/);
      await refused(db, "ALTER TABLE company_settings ADD COLUMN sneaky int", /must be owner of table company_settings/);
      await refused(db, "DROP TABLE checkout_sessions", /must be owner of table checkout_sessions/);
      await refused(db, "TRUNCATE company_settings", /permission denied for table company_settings/);
    }));

  it("can't read the migration bookkeeping", () =>
    rolledBack(async (db) => {
      await refused(db, "SELECT * FROM public.schema_migrations", /permission denied for table schema_migrations/);
    }));
});

// Work with no person behind it (src/tenant/service.ts, migration 0005).
// test/billing-webhook.test.ts tests what it may do; this, what it may not.
describe("the service roles", { timeout: 120_000 }, () => {
  const as = async <T>(service: ServiceName, fn: (db: Client) => Promise<T>) => {
    const { a } = await twoCompanies();
    return forService(asService(service, { orgId: a.orgId, requestId: "test-request" }), fn);
  };
  const DENIED = /permission denied/;

  it.each(Object.keys(SERVICE_ROLES) as ServiceName[])("%s can't read settings, tiers or the audit log", (service) =>
    as(service, async (db) => {
      expect((await db.query("SELECT current_user AS role")).rows).toEqual([{ role: SERVICE_ROLES[service] }]);
      for (const table of ["company_settings", "tenants", "audit_log"]) await refused(db, `SELECT * FROM ${table}`, DENIED);
      await refused(db, "UPDATE company_settings SET currency = 'USD'", DENIED);
    }),
  );

  it("sees one company only, and the role ends with its transaction", async () => {
    const { a, b } = await twoCompanies();
    // Both are on a plan (test/auth.ts), so B's row is there to be seen.
    await as("billing", async (db) => {
      expect((await db.query("SELECT org_id FROM company_plans")).rows).toEqual([{ org_id: a.orgId }]);
      expect((await db.query("SELECT org_id FROM company_plans WHERE org_id = $1", [b.orgId])).rows).toEqual([]);
    });
    const next = await forTenant({ orgId: a.orgId, placement: { tier: "shared" } }, (db) => db.query("SELECT current_user AS role"));
    expect(next.rows).toEqual([{ role: "stockroom_app" }]);
  });
});

describe("the owner role", () => {
  it("is a different role from the connector, and the one that owns the tables", async () => {
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = ANY($1::text[])`,
        [COMPANY_TABLES],
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].tableowner).not.toBe("stockroom_app");
  });
});
