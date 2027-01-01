import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { runInDurableObject } from "cloudflare:test";
import { userState } from "../../src/state";
import { withOwnerDb } from "../owner-db";
import { idsOf, stockOf } from "../sample";
import { usageOf } from "../plans";
import { callConfirmed, callTool, everyTool } from "../rpc";
import { companies, expectNoneOf, type Company } from "./companies";

beforeAll(async () => void (await companies()), 600_000);

// Company A (shared tier) tries to reach company B (dedicated tier) through
// EVERY tool, with B's real IDs and emails as input. Then the same the other
// way round. Every attempt must fail: no B data, and no change to B.

/** IDs of the other company's. In a database of its own, they may be IDs of ours too: then the call is about ours. */
type Target = { product_id: number; supplier_id: number };
const targetOf = async (c: Company): Promise<Target> => {
  const { products, suppliers } = await idsOf(c.manager.orgId, c.database);
  return { product_id: Math.max(...Object.values(products)), supplier_id: Math.max(...Object.values(suppliers)) };
};

/** For each tool, the calls an attacker makes to reach `them`. A new tool must be added here. */
function attacks(them: Company, target: Target): Record<string, object[]> {
  const { product_id, supplier_id } = target;
  const order_number = "PO-1001"; // both companies have one: each must meet its own
  const draft = { supplier_id, lines: [{ product_id, quantity: 1 }] };
  const ids = { org_id: them.manager.orgId, orgId: them.manager.orgId, tenant_id: them.manager.orgId, user_id: them.manager.userId };
  return {
    whoami: [{}, ids],
    list_company_members: [{}, ids],
    get_company_settings: [{}, ids],
    get_my_plan: [{}, ids],
    upgrade_plan: [{ plan: "pro" }, { plan: "pro", ...ids }],
    // Writes: must fail, or land only in the attacker's own company.
    update_company_settings: [{ currency: "USD", ...ids }, { currency: "USD" }],
    invite_member: [{ email: them.staffEmail, ...ids }, { email: them.staffEmail }],
    show_stock: [{}, { search: them.marker }, { category: `${them.marker} Paper` }, ids],
    list_stock_movements: [{ product_id }, { product_id, ...ids }],
    list_suppliers: [{ include_inactive: true }, { search: them.marker }, ids],
    list_purchase_orders: [{}, { supplier_id }, ids],
    show_dashboard: [{ show: ["stock_value", "most_used", "low_list", "count_list", "open_order_list"] }, ids],
    open_reorder_form: [{}, { supplier_id }, { products: [{ product_id }] }, { supplier_id, ...ids }],
    show_purchase_order: [{ order_number }, { order_number, ...ids }],
    record_stock_movement: [{ product_id, kind: "received", quantity: 3 }, { product_id, kind: "received", quantity: 3, ...ids }],
    record_stock_counts: [{ counts: [{ product_id, counted: 1 }] }, { counts: [{ product_id, counted: 1, ...ids }] }],
    save_draft_order: [draft, { ...draft, ...ids }],
    receive_delivery: [{ order_number }, { order_number, ...ids }],
    place_purchase_order: [{ order_number }, { order_number, ...ids }],
    cancel_purchase_order: [{ order_number }, { order_number, ...ids }],
    save_products: [{ products: [{ product_id, reorder_point: 1 }] }, { products: [{ name: "New", unit: "piece", supplier_id }] }, { products: [{ product_id, ...ids }] }],
    save_supplier: [{ supplier_id, phone: "000" }, { supplier_id, phone: "000", ...ids }],
    remove_member: [{ email: them.managerEmail }, { email: them.staffEmail }, { email: them.staffEmail, ...ids }],
  };
}

/** Everything of a company's, read as the owner. Not the audit log or the usage: those are checked below. */
async function everythingOf(c: Company) {
  const rows = (table: string, database: Company["database"]) =>
    withOwnerDb(async (db) => (await db.query(`SELECT * FROM ${table} WHERE org_id = $1 ORDER BY 1`, [c.manager.orgId])).rows, database);
  const d1 = async (sql: string) => (await env.AUTH_DB.prepare(sql).bind(c.manager.orgId).all()).results;
  return {
    settings: [await rows("company_settings", "shared"), await rows("company_settings", "enterprise")],
    stock: [await stockOf(c.manager.orgId, "shared"), await stockOf(c.manager.orgId, "enterprise")],
    tenants: await rows("tenants", "shared"),
    plan: await rows("company_plans", "shared"),
    checkouts: await rows("checkout_sessions", "shared"),
    members: await d1("SELECT userId, role FROM member WHERE organizationId = ?1 ORDER BY userId"),
    invitations: await d1("SELECT id, email FROM invitation WHERE organizationId = ?1 ORDER BY id"),
    toolCalls: (await usageOf(c.manager.orgId)).toolCalls,
  };
}

describe.each([
  ["A (shared) attacking B (dedicated)", (c: { a: Company; b: Company }) => [c.a, c.b] as const],
  ["B (dedicated) attacking A (shared)", (c: { a: Company; b: Company }) => [c.b, c.a] as const],
])("%s", (_label, pick) => {
  it("has an attack for every tool the server lists (a new tool without one fails here)", async () => {
    const [me, them] = pick(await companies());
    const listed = (await everyTool(me.manager.token)).tools.map((t) => t.name as string);
    expect(Object.keys(attacks(them, await targetOf(them))).sort()).toEqual(listed.sort());
  });

  it("gets none of the other company's data from any tool, as manager and as staff, and changes nothing there", async () => {
    const [me, them] = pick(await companies());
    const before = await everythingOf(them);
    const target = await targetOf(them);
    expect(before.settings.flat()).toHaveLength(1); // the target is really there
    // Both at once: two people, each with their own limits.
    const attackAs = async (caller: Company["manager"]) => {
      for (const [tool, calls] of Object.entries(attacks(them, target))) {
        await runInDurableObject(userState(caller), (_i, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));
        for (const args of calls) {
          // Confirmed, so that a write attack really runs.
          const res = await callConfirmed(tool, args, caller.token);
          expectNoneOf(them, res, `${tool} ${JSON.stringify(args)}`, args);
          // A call stopped by a limit would prove nothing.
          expect(JSON.stringify(res), tool).not.toMatch(/Rate limit reached|Plan limit reached/);
        }
      }
    };
    await Promise.all([me.manager, me.staff].map(attackAs));
    expect(await everythingOf(them)).toEqual(before);
    // The one write that needs no ID worked, for the attacker's own company only.
    const own = await callTool("get_company_settings", {}, me.staff.token);
    expect(own.result.structuredContent.settings.currency).toBe("USD");
    // No line about it in the other company's audit log either.
    const actors = await withOwnerDb(async (db) => (await db.query<{ actor: string }>("SELECT DISTINCT actor FROM audit_log WHERE org_id = $1", [them.manager.orgId])).rows, them.database);
    for (const { actor } of actors) expect([them.manager.userId, them.staff.userId]).toContain(actor);
  }, 900_000);
});

describe("the other company's people look exactly like strangers", () => {
  it("remove_member answers the same for B's real people as for made-up ones", async () => {
    const { a, b } = await companies();
    const strip = (t: string) => t.replace(/\S+@\S+/g, "EMAIL");
    const removeB = await callConfirmed("remove_member", { email: b.staffEmail }, a.manager.token);
    const removeNobody = await callConfirmed("remove_member", { email: "no.one@nowhere.test" }, a.manager.token);
    expect(removeB.result.isError).toBe(true);
    expect(strip(removeB.result.content[0].text)).toBe(strip(removeNobody.result.content[0].text));
  });
});
