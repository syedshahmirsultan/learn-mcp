import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "../src/db/client";
import { withOwnerDb } from "./owner-db";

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

  it("is not a member of any role, so it inherits no one's BYPASSRLS (e.g. neon_superuser)", async () => {
    const { rows } = await withDb(env.HYPERDRIVE.connectionString, (db) =>
      db.query(
        `SELECT r.rolname FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid
          WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)`,
      ),
    );
    expect(rows).toEqual([]);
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
