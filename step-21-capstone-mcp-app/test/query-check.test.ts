import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { readPlan, unfinishedCheckouts } from "../src/billing/store";
import { readSettings } from "../src/company/settings";
import { forTenant } from "../src/db/tenant";
import { cancelOrder, placeOrder, readOrder, readOrders, receiveDelivery, saveDraft } from "../src/inventory/orders";
import { PARTS, readDashboard } from "../src/inventory/dashboard";
import { readReorder } from "../src/inventory/reorder";
import { planProducts, saveProducts } from "../src/inventory/products";
import { lockLevels, readMovements, readStock, recordCounts, recordMovement } from "../src/inventory/stock";
import { findSupplier, readSuppliers, saveSupplier } from "../src/inventory/suppliers";
import { withOwnerDb } from "./owner-db";
import { idsOf, STOCK_TABLES } from "./sample";
import { twoCompanies } from "./two-companies";

/**
 * THE QUERY CHECK: does every query filter by company ITSELF?
 *
 * The data matrix can't tell. Row-level security hides B's rows from the
 * connector role whether or not a query says WHERE org_id = $1, so a query
 * that forgot its filter still passes the matrix, and the only thing keeping
 * B's rows out is the policy. One more mistake (a policy dropped in a later
 * migration, a role that bypasses it) and it leaks.
 *
 * So here every query function the tools use runs twice for company A:
 *   1. as the connector, through forTenant (row-level security on), and
 *   2. as the OWNER role, which on Neon has BYPASSRLS, so the policies don't
 *      apply and only the query's own org_id filter can keep B's rows out.
 * The results must be identical. A query with no org_id filter returns B's
 * rows too in run 2, and the test fails, naming the query.
 *
 * ADD EVERY NEW QUERY FUNCTION HERE.
 */

/** Runs fn as the owner (no row-level security) with company A set, then rolls back. */
function asOwnerBypassingRls<T>(orgId: string, fn: (db: Client) => Promise<T>): Promise<T> {
  return withOwnerDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await fn(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
}

/** Both ways, for company A; returns [connector result, owner result]. */
async function bothWays<T>(fn: (db: Client, orgId: string) => Promise<T>): Promise<[T, T]> {
  const { a } = await twoCompanies();
  const viaRls = await forTenant({ orgId: a.orgId, placement: { tier: "shared" } }, (db) => fn(db, a.orgId), { readOnly: true });
  const ownFilterOnly = await asOwnerBypassingRls(a.orgId, (db) => fn(db, a.orgId));
  return [viaRls, ownFilterOnly];
}

describe("query check: every tool query filters by company on its own", () => {
  it("precondition: the owner role really bypasses row-level security", async () => {
    const { a, b } = await twoCompanies();
    const seen = await asOwnerBypassingRls(a.orgId, async (db) => (await db.query("SELECT 1 FROM company_settings WHERE org_id = $1", [b.orgId])).rowCount);
    // If this were 0, the comparisons below would prove nothing.
    expect(seen).toBe(1);
  });

  it("the company's settings", async () => {
    const [rls, own] = await bothWays((db, org) => readSettings(db, org));
    expect(rls).not.toBeNull();
    expect(own).toEqual(rls);
  });

  it("the company's plan", async () => {
    const [rls, own] = await bothWays((db, org) => readPlan(db, org));
    expect(own).toEqual(rls);
  });

  it("the company's unfinished Checkout sessions: B's is never found", async () => {
    const { b } = await twoCompanies();
    await withOwnerDb((db) => db.query("INSERT INTO checkout_sessions (session_id, org_id, user_id, plan) VALUES ($1, $2, $3, 'pro')", [`cs_query_${crypto.randomUUID()}`, b.orgId, b.userId]));
    const [rls, own] = await bothWays((db, org) => unfinishedCheckouts(db, org));
    expect(own).toEqual(rls);
  });
});

describe("query check: products, suppliers and orders", () => {
  /** A's own rows, as the connector, and the same as the owner without row-level security. */
  const same = async (name: string, fn: (db: Client, org: string) => Promise<unknown>) => {
    const [rls, own] = await bothWays(fn);
    expect(JSON.stringify(rls).length, name).toBeGreaterThan(50); // not two empty answers
    expect(own, name).toEqual(rls);
  };

  it("every query that reads", async () => {
    const { a } = await twoCompanies();
    const ids = await idsOf(a.orgId);
    const product = ids.products["Hand soap"];
    const supplier_id = ids.suppliers["Noor Distributors"];
    await same("readStock", (db, org) => readStock(db, org, {}, 50));
    await same("readStock, low", (db, org) => readStock(db, org, { search: "soap", lowOnly: true }, 50));
    await same("readMovements", (db, org) => readMovements(db, org, product, 50));
    await same("readSuppliers", (db, org) => readSuppliers(db, org, {}, 50));
    await same("findSupplier", (db, org) => findSupplier(db, org, { supplier_id }));
    await same("readOrders", (db, org) => readOrders(db, org, {}, 50));
    await same("readOrder", (db, org) => readOrder(db, org, 1001)); // B has a PO-1001 too
    await same("readDashboard", (db, org) => readDashboard(db, org, PARTS, 30));
    await same("readReorder", (db, org) => readReorder(db, org, {}));
    await same("readReorder, products", (db, org) => readReorder(db, org, { products: [{ product_id: product }] }));
    await same("planProducts", (db, org) => planProducts(db, org, [{ product_id: product, supplier_id, unit_cost: 1 }, { name: "Shampoo", size: "200 ml" }]));
  });

  it("every query that writes: as the owner, with A's company, B's rows stay as they are and B's IDs are unknown", async () => {
    const { a, b } = await twoCompanies();
    const mine = await idsOf(a.orgId);
    const theirs = await idsOf(b.orgId);
    const product_id = mine.products["Hand soap"];
    const supplier_id = mine.suppliers["Noor Distributors"];
    const foreign = { product_id: Object.values(theirs.products)[0], supplier_id: Object.values(theirs.suppliers)[0] };

    const all = async (db: Client) => {
      const rows: unknown[] = [];
      for (const t of STOCK_TABLES) rows.push((await db.query(`SELECT to_jsonb(t) AS row FROM ${t} t WHERE org_id = $1 ORDER BY to_jsonb(t)::text`, [b.orgId])).rows);
      return rows;
    };
    await asOwnerBypassingRls(a.orgId, async (db) => {
      const before = await all(db);
      const line = { product_id, quantity: 2 };
      await recordMovement(db, a.orgId, a.userId, { product_id, kind: "received", quantity: 2 });
      await recordCounts(db, a.orgId, a.userId, [{ product_id, counted: 5 }]);
      const made = await saveDraft(db, a.orgId, a.userId, { supplier_id, lines: [line] });
      // The sample's draft: PO-1003. B's numbers 1001 and 1002 are A's as well.
      await saveDraft(db, a.orgId, a.userId, { po: 1003, supplier_id, lines: [line] });
      await placeOrder(db, a.orgId, a.userId, 1003);
      await receiveDelivery(db, a.orgId, a.userId, 1002);
      await cancelOrder(db, a.orgId, a.userId, Number(made.order_number.slice(3)));
      await saveSupplier(db, a.orgId, { supplier_id, phone: "111" });
      await saveProducts(db, a.orgId, [{ product_id, reorder_point: 1, supplier_id, unit_cost: 1, category: "Paper" }, { name: "Stapler", unit: "piece" }]);
      expect(await all(db)).toEqual(before);

      for (const attempt of [
        () => readMovements(db, a.orgId, foreign.product_id, 5),
        () => readReorder(db, a.orgId, { supplier_id: foreign.supplier_id }),
        () => readReorder(db, a.orgId, { products: [{ product_id: foreign.product_id }] }),
        () => lockLevels(db, a.orgId, [foreign.product_id]),
        () => findSupplier(db, a.orgId, foreign),
        () => saveDraft(db, a.orgId, a.userId, { supplier_id: foreign.supplier_id, lines: [line] }),
        () => saveDraft(db, a.orgId, a.userId, { supplier_id, lines: [{ product_id: foreign.product_id, quantity: 1 }] }),
        () => saveProducts(db, a.orgId, [{ product_id: foreign.product_id, name: "Taken" }]),
        () => saveProducts(db, a.orgId, [{ product_id, supplier_id: foreign.supplier_id }]),
      ]) {
        await expect(attempt()).rejects.toThrow(/Your company has no (product|supplier)/);
      }
    });
  });
});

describe("query check: every tool reaches the database through forTenant", () => {
  // Static, because a forgotten forTenant fails closed (no rows) rather than
  // leaking, and a tool that returns nothing can look like "no data yet".
  it("no tool or query module opens its own connection", () => {
    // The source files are read in Node by vitest.config.ts (the Workers
    // runtime can't read the project's files) and passed in as a binding.
    const files = Object.entries(env.TEST_SOURCES).filter(([path]) => !/^src\/db\//.test(path));
    expect(files.length).toBeGreaterThan(25);
    const offenders = files
      // Type-only imports (import type { Client } from "pg") are fine: they
      // vanish at build time and open nothing.
      .filter(([, text]) => /from\s+["'](pg|[./]*db\/client)["']/.test(text.replace(/import type [^;]+;/g, "")))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
