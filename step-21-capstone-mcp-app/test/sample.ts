import { loadSample } from "../db/seed/load";
import { SAMPLES, type Sample, type SampleName } from "../db/seed/samples";
import type { TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";

/**
 * Loads a sample company (db/seed) into a test company. With a marker, every
 * text in it contains the marker, so a test can search any answer for it.
 */
export async function giveSample(who: TestUser, sample: SampleName, marker = "", database: "shared" | "enterprise" = "shared"): Promise<void> {
  const source: Sample = SAMPLES[sample];
  const mark = <T extends string | undefined>(text: T) => (marker && text ? `${marker} ${text}` : text) as T;
  await withOwnerDb(
    (db) =>
      loadSample(db, who.orgId, who.userId, {
        ...source,
        suppliers: source.suppliers.map((s) => ({ ...s, name: mark(s.name), phone: mark(s.phone), notes: mark(s.notes) })),
        products: source.products.map((p) => ({ ...p, name: mark(p.name), category: mark(p.category), code: mark(p.code) })),
        movements: source.movements.map((m) => ({ ...m, note: mark(m.note) })),
        orders: source.orders.map((o) => ({ ...o, notes: mark(o.notes) })),
      }),
    database,
  );
}

/** The tables of the stock and the orders, parents first. */
export const STOCK_TABLES = ["categories", "suppliers", "products", "supplier_products", "purchase_order_counters", "purchase_orders", "purchase_order_lines", "stock_movements"] as const;

/** Every row of a company's stock and orders, read as the owner. */
export const stockOf = (orgId: string, database: "shared" | "enterprise" = "shared") =>
  withOwnerDb(async (db) => {
    const all: Record<string, unknown[]> = {};
    for (const table of STOCK_TABLES) all[table] = (await db.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE org_id = $1 ORDER BY to_jsonb(t)::text`, [orgId])).rows;
    return all;
  }, database);

/** IDs of a company's products and suppliers, by name. */
export const idsOf = (orgId: string, database: "shared" | "enterprise" = "shared") =>
  withOwnerDb(async (db) => {
    const byName = async (sql: string) => Object.fromEntries((await db.query<{ name: string; id: number }>(sql, [orgId])).rows.map((r) => [r.name, r.id]));
    return {
      products: await byName("SELECT name, product_id::float8 AS id FROM products WHERE org_id = $1"),
      suppliers: await byName("SELECT name, supplier_id::float8 AS id FROM suppliers WHERE org_id = $1"),
    };
  }, database);
