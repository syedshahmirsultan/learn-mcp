import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "../src/db/client";
import { forService, forTenant } from "../src/db/tenant";
import { asService, SERVICE_ROLES, type ServiceName } from "../src/tenant/service";
import { withOwnerDb } from "./owner-db";
import { twoCompanies } from "./two-companies";

// The Worker's database role (migration 0006). These run through the same
// HYPERDRIVE binding the tools use, so they check the rights the server
// really has, not the owner's.

const BUSINESS_TABLES = ["categories", "customers", "products", "orders", "order_items"];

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

  it("can read every business table, and insert only orders and their lines", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query<{ table: string; select: boolean; insert: boolean; update: boolean; delete: boolean; truncate: boolean }>(
        `SELECT t AS table,
                has_table_privilege(t, 'SELECT')   AS select,
                has_table_privilege(t, 'INSERT')   AS insert,
                has_table_privilege(t, 'UPDATE')   AS update,
                has_table_privilege(t, 'DELETE')   AS delete,
                has_table_privilege(t, 'TRUNCATE') AS truncate
           FROM unnest($1::text[]) AS t`,
        [BUSINESS_TABLES],
      ),
    );
    const writes = new Set(["orders", "order_items"]);
    for (const r of rows) {
      expect(r, r.table).toEqual({
        table: r.table,
        select: true,
        insert: writes.has(r.table),
        update: false,
        delete: false,
        // Row-level security doesn't cover TRUNCATE, so nobody gets it.
        truncate: false,
      });
    }
  });

  it("can't change the schema", () =>
    rolledBack(async (db) => {
      await refused(db, "CREATE TABLE public.sneaky (id int)", /permission denied for schema public/);
      await refused(db, "ALTER TABLE orders ADD COLUMN sneaky int", /must be owner of table orders/);
      await refused(db, "DROP TABLE order_items", /must be owner of table order_items/);
      await refused(db, "TRUNCATE orders", /permission denied for table orders/);
    }));

  it("can't read the migration bookkeeping or run the seed function", () =>
    rolledBack(async (db) => {
      await refused(db, "SELECT * FROM public.schema_migrations", /permission denied for table schema_migrations/);
      await refused(db, "SELECT copy_demo_sales('org_x')", /permission denied for function copy_demo_sales/);
    }));
});

// Jobs with no person behind them (src/tenant/service.ts, migration 0020).
describe("the service roles", { timeout: 120_000 }, () => {
  const as = async <T>(service: ServiceName, fn: (db: Client) => Promise<T>) => {
    const { a } = await twoCompanies();
    return forService(asService(service, { orgId: a.orgId, requestId: "test-request" }), fn);
  };
  const DENIED = /permission denied/;

  it.each(Object.keys(SERVICE_ROLES) as ServiceName[])("%s can't read a sale, save an order, or read settings", (service) =>
    as(service, async (db) => {
      expect((await db.query("SELECT current_user AS role")).rows).toEqual([{ role: SERVICE_ROLES[service] }]);
      for (const table of [...BUSINESS_TABLES, "company_settings", "company_playbook", "policy_passages", "tenants"]) {
        await refused(db, `SELECT * FROM ${table}`, DENIED);
      }
      await refused(db, "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ('x', 'SO-1', 1, '2025-01-01')", DENIED);
      await refused(db, "INSERT INTO event_outbox (org_id, seq, name, dedupe_key, data, user_id, request_id) VALUES ('x', 1, 'n', 'k', '{}', 'u', 'r')", DENIED);
    }),
  );

  it("the import closer can't say that a row became an order, and can't restart an import", () =>
    as("import-closer", async (db) => {
      await refused(db, "INSERT INTO import_rows (org_id, import_id, row_number, order_id) VALUES ('x', gen_random_uuid(), 2, 1)", DENIED);
      await refused(db, "UPDATE imports SET status = 'queued'", DENIED);
      await refused(db, "SELECT * FROM event_outbox", DENIED);
    }));

  it("the report closer can end a report, but not read or publish one", async () => {
    const { a } = await twoCompanies();
    const { rows } = await withOwnerDb((db) =>
      db.query("INSERT INTO sales_reports (org_id, report_id, started_by, year, status, report) VALUES ($1, gen_random_uuid(), $2, 2025, 'awaiting_approval', '{}') RETURNING report_id", [a.orgId, a.userId]),
    );
    const id = rows[0].report_id as string;
    await as("report-closer", async (db) => {
      await refused(db, "SELECT report FROM sales_reports", DENIED);
      await refused(db, "UPDATE sales_reports SET approved_by = 'me', published_at = now(), status = 'published'", DENIED);
      await refused(db, `UPDATE sales_reports SET status = 'published' WHERE report_id = '${id}'`, /violates check constraint/);
      expect((await db.query("UPDATE sales_reports SET status = 'expired', error = 'Too late.' WHERE report_id = $1", [id])).rowCount).toBe(1);
    });
  });

  it("sees one company only, and the role ends with its transaction", async () => {
    const { a, b } = await twoCompanies();
    await withOwnerDb((db) =>
      db.query("INSERT INTO event_outbox (org_id, seq, name, dedupe_key, data, user_id, request_id) VALUES ($1, 1, 'order.created', 'roles-test', '{}', $2, 'r')", [b.orgId, b.userId]),
    );
    await as("event-publisher", async (db) => {
      expect((await db.query("SELECT * FROM event_outbox WHERE org_id = $1", [b.orgId])).rows).toEqual([]);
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
        [BUSINESS_TABLES],
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].tableowner).not.toBe("stockroom_app");
  });
});
