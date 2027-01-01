import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Client } from "pg";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { COMPARISON_NAMES } from "../src/sales/compare";
import { QUESTION_NAMES } from "../src/sales/questions";
import { GROUPING_NAMES } from "../src/sales/totals";
import { SALES_TABLES } from "./company-tables";
import { withOwnerDb } from "./owner-db";
import { callTool, rpc } from "./rpc";
import { B_EMAIL, B_PRODUCT, MARKER, twoCompanies } from "./two-companies";

/**
 * THE DATA MATRIX (book lesson 19.12). Acting as company A, try every table
 * and every tool, and find nothing of company B's. Also check that A still
 * sees ALL of its own data, because a "fix" that hides everything would pass
 * a test that only looks for leaks.
 *
 * Planted bugs it caught (see NOTES.md):
 * - a policy WITH CHECK (true): "refuses to write a row for another company" fails
 * - a tool query run outside forTenant: that tool's "sees all its own data" check fails
 */

/** Every sales and policy table: each one gets the same checks. The other company tables are in operations-matrix.test.ts. */
const TABLES = SALES_TABLES;

/** How many rows a company really has in each table, counted by the owner role. */
async function ownerCounts(orgId: string): Promise<Record<string, number>> {
  return withOwnerDb(async (db) => {
    const out: Record<string, number> = {};
    for (const t of TABLES) {
      out[t] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t} WHERE org_id = $1`, [orgId])).rows[0].n;
    }
    return out;
  });
}

/** Expects a statement to be refused inside a transaction, then carries on. */
async function refused(db: Client, sql: string, params: unknown[], pattern: RegExp) {
  await db.query("SAVEPOINT attempt");
  await expect(db.query(sql, params)).rejects.toThrow(pattern);
  await db.query("ROLLBACK TO SAVEPOINT attempt");
}

describe("data matrix: every table, as company A", () => {
  it.each(TABLES)("%s: A sees exactly its own rows, none of B's", async (table) => {
    const { a, b } = await twoCompanies();
    const expected = await ownerCounts(a.orgId);
    // No WHERE org_id here on purpose: this tests the policy, not our filters.
    const { rows } = await forTenant(
      { orgId: a.orgId, placement: { tier: "shared" } },
      (db) =>
        db.query<{ total: number; others: number; b_rows: number }>(
          `SELECT count(*)::int AS total,
                  count(*) FILTER (WHERE org_id <> $1)::int AS others,
                  count(*) FILTER (WHERE org_id = $2)::int AS b_rows
             FROM ${table}`,
          [a.orgId, b.orgId],
        ),
      { readOnly: true },
    );
    expect(rows[0]).toEqual({ total: expected[table], others: 0, b_rows: 0 });
  });

  it("with no company set, every table is empty (fails closed), even on a connection that set one before", async () => {
    const { a } = await twoCompanies();
    await withDb(env.HYPERDRIVE.connectionString, async (db) => {
      // A previous transaction on this same connection set a company...
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [a.orgId]);
      await db.query("COMMIT");
      // ...and it ended with that transaction.
      for (const t of TABLES) {
        const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`);
        expect(rows[0].n, t).toBe(0);
      }
    });
  });

  it("refuses to write a row for another company (WITH CHECK)", async () => {
    const { a, b } = await twoCompanies();
    await forTenant({ orgId: a.orgId, placement: { tier: "shared" } }, async (db) => {
      // B's real customer and order ids, so only the policy can stop these.
      const { rows } = await withOwnerDb((owner) =>
        owner.query<{ customer_id: number; order_id: number; product_id: number }>(
          `SELECT c.customer_id, o.order_id, p.product_id
             FROM customers c, orders o, products p
            WHERE c.org_id = $1 AND c.email = $2 AND o.org_id = $1 AND o.order_no = 'SO-9999' AND p.org_id = $1 AND p.name = $3`,
          [b.orgId, B_EMAIL, B_PRODUCT],
        ),
      );
      const { customer_id, order_id, product_id } = rows[0];
      const rls = /row-level security policy/;
      await refused(
        db,
        "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'SO-7777', $2, '2025-06-01')",
        [b.orgId, customer_id],
        rls,
      );
      await refused(
        db,
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)",
        [b.orgId, order_id, product_id],
        rls,
      );
      // Rolled back below either way: this test must never change B's data.
      throw new RollBack();
    }).catch((err) => {
      if (!(err instanceof RollBack)) throw err;
    });
  });
});

class RollBack extends Error {}

describe("data matrix: every tool and resource, as company A", () => {
  /** The calls to make, and what A must see of its OWN data in each. */
  const calls: [string, string, object, (r: any) => void][] = [
    ...QUESTION_NAMES.map(
      (q) => [`answer_business_question ${q}`, "answer_business_question", { question: q, limit: 50 }, (r: any) => expect(r.structuredContent.rows.length).toBeGreaterThan(0)] as [string, string, object, (r: any) => void],
    ),
    ["answer_business_question average_order_value", "answer_business_question", { question: "average_order_value" }, (r) =>
      expect(r.structuredContent.rows[0]).toMatchObject({ orders: 119, revenue: 1127970 })],
    ...COMPARISON_NAMES.map(
      (q) => [`compare_designs ${q}`, "compare_designs", { question: q }, (r: any) => expect(r.structuredContent.normalized.length).toBeGreaterThan(0)] as [string, string, object, (r: any) => void],
    ),
    ["describe_schema", "describe_schema", {}, (r) =>
      expect(r.structuredContent.tables.find((t: any) => t.table === "orders").rowsInYourCompany).toBe(119)],
    ["list_orders", "list_orders", { limit: 50 }, (r) => expect(r.structuredContent.matching).toEqual({ orders: 119, revenue: 1127970 })],
    ["list_orders (B's customer)", "list_orders", { customer: MARKER }, (r) => expect(r.structuredContent.matching.orders).toBe(0)],
    ["list_orders (B's product)", "list_orders", { product: MARKER }, (r) => expect(r.structuredContent.matching.orders).toBe(0)],
    ...GROUPING_NAMES.map(
      (g) => [`get_sales_summary ${g}`, "get_sales_summary", { groupBy: g, limit: 50 }, (r: any) => expect(r.structuredContent.total).toEqual({ orders: 119, revenue: 1127970 })] as [string, string, object, (r: any) => void],
    ),
    ["show_dashboard", "show_dashboard", { from: "2000-01-01", to: "2025-12-31", parts: [{ kind: "kpi", metric: "revenue" }, { kind: "chart", by: "customer", limit: 10 }, { kind: "table", of: "orders", limit: 20 }] }, (r) => {
      expect(r.structuredContent.parts[0].value).toBe(1127970);
      expect(r.structuredContent.parts[2].matching).toEqual({ orders: 119, revenue: 1127970 });
    }],
    ["create_order with B's customer", "create_order", { customerEmail: B_EMAIL, items: [{ product: "Stapler Heavy Duty", quantity: 1 }] }, (r) =>
      expect(r.content[0].text).toContain("No customer with the email")],
    ["create_order with B's product", "create_order", { customerEmail: "ayesha@khanstationers.pk", items: [{ product: B_PRODUCT, quantity: 1 }] }, (r) =>
      expect(r.content[0].text).toContain("No product named")],
  ];

  it.each(calls)("%s: sees its own data and nothing of B's", async (_label, tool, args, ownData) => {
    const { a, b } = await twoCompanies();
    const res = (await callTool(tool, args, a.token)).result;
    ownData(res);
    // A's own input may be echoed back ("No customer with the email ...");
    // that's not a leak, so take it out before searching for B's data.
    let everything = JSON.stringify(res).toLowerCase();
    for (const value of JSON.stringify(args).toLowerCase().match(/"[^"]*"/g) ?? []) {
      everything = everything.split(value.slice(1, -1)).join("<input>");
    }
    expect(everything).not.toContain(MARKER.toLowerCase());
    expect(everything).not.toContain(b.orgId.toLowerCase());
  });

  it("sales://schema resource: own row counts, nothing of B's", async () => {
    const { a, b } = await twoCompanies();
    const res = await rpc(1, "resources/read", { uri: "sales://schema" }, "sales://schema", a.token);
    const text = JSON.stringify(res);
    expect(text).toContain("## orders (119 rows in your company)");
    expect(text.toLowerCase()).not.toContain(MARKER.toLowerCase());
    expect(text).not.toContain(b.orgId);
  });

  it("B still sees its own extra order (the marker data is real, so the checks above mean something)", async () => {
    const { b } = await twoCompanies();
    const res = (await callTool("list_orders", { customer: MARKER }, b.token)).result;
    expect(res.structuredContent.matching.orders).toBe(1);
  });
});
