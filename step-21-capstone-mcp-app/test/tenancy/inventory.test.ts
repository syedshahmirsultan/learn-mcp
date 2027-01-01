import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { userState } from "../../src/state";
import { withOwnerDb } from "../owner-db";
import { callConfirmed, callTool } from "../rpc";
import { giveSample, idsOf, stockOf } from "../sample";
import { signUpTestUser, type TestUser } from "../auth";

/**
 * TWO COMPANIES IN THE SAME TABLES. every-tool.test.ts attacks across the
 * shared and the dedicated tier; here both are on the shared tier, where the
 * other company's rows really are next to ours and only org_id divides them.
 *
 * Each has the other's REAL IDs, and both have an order PO-1001. Everything
 * readable of a company contains its marker.
 */
const MARKERS = ["Zgrocer", "Zpapers"] as const;
interface Side {
  user: TestUser;
  marker: string;
  product: number;
  supplier: number;
}
let sides: [Side, Side];

beforeAll(async () => {
  const make = async (marker: string, sample: "grocery" | "stationery"): Promise<Side> => {
    const user = await signUpTestUser(`${marker} owner`);
    await giveSample(user, sample, marker);
    const ids = await idsOf(user.orgId);
    return { user, marker, product: Object.values(ids.products)[0], supplier: Object.values(ids.suppliers)[0] };
  };
  sides = await Promise.all([make(MARKERS[0], "grocery"), make(MARKERS[1], "stationery")]);
}, 300_000);

describe.each([
  ["the grocery against the stationer", 0, 1],
  ["the stationer against the grocery", 1, 0],
] as const)("%s", (_label, mine, theirs) => {
  it("lists hold all of its own rows and none of the other's", async () => {
    const [me, them] = [sides[mine], sides[theirs]];
    const own = await stockOf(me.user.orgId);
    const expected: [string, string, number][] = [
      ["show_stock", "products", own.products.length],
      ["list_suppliers", "suppliers", own.suppliers.length],
      ["list_purchase_orders", "orders", own.purchase_orders.length],
    ];
    for (const [tool, key, count] of expected) {
      const { result } = await callTool(tool, {}, me.user.token);
      expect(result.structuredContent[key], tool).toHaveLength(count);
      expect(result.structuredContent.matching, tool).toBe(count);
      expect(JSON.stringify(result), tool).toContain(me.marker);
      expect(JSON.stringify(result), tool).not.toContain(them.marker);
      // Asking for the other company by name finds nothing. (Orders can't be searched by name.)
      if (tool !== "list_purchase_orders") expect((await callTool(tool, { search: them.marker }, me.user.token)).result.structuredContent[key], tool).toEqual([]);
    }
  });

  it("the dashboard and the reorder form add up its own rows only", async () => {
    const [me, them] = [sides[mine], sides[theirs]];
    for (const [tool, args] of [["show_dashboard", { show: ["stock_value", "low_items", "open_orders", "most_used", "low_list", "count_list", "open_order_list"] }], ["open_reorder_form", {}]] as const) {
      const { result } = await callTool(tool, args, me.user.token);
      expect(result.isError, tool).toBeFalsy();
      expect(JSON.stringify(result), tool).toContain(me.marker);
      expect(JSON.stringify(result), tool).not.toContain(them.marker);
    }
    // By hand from the samples. Papers: 34x14.50 + 81x4.25 + 430x0.90 + 15x2.75 + 9x18 + 3x1.75.
    const { cards } = (await callTool("show_dashboard", { show: ["stock_value"] }, me.user.token)).result.structuredContent;
    expect(cards[0].value).toBe(me.marker === "Zgrocer" ? 70_165 : 1_432.75);
  });

  it("the same order number opens each company's own order", async () => {
    const [me, them] = [sides[mine], sides[theirs]];
    const text = JSON.stringify(await callTool("show_purchase_order", { order_number: "PO-1001" }, me.user.token));
    expect(text).toContain(me.marker);
    expect(text).not.toContain(them.marker);
  });

  it("the other company's real IDs answer exactly like made-up ones, in every tool that takes one, and nothing changes there", async () => {
    const [me, them] = [sides[mine], sides[theirs]];
    const before = { mine: await stockOf(me.user.orgId), theirs: await stockOf(them.user.orgId) };
    const NOBODY = 987_654_321;
    const attacks = (product_id: number, supplier_id: number): [string, object][] => [
      ["list_stock_movements", { product_id }],
      ["open_reorder_form", { products: [{ product_id }] }],
      ["open_reorder_form", { supplier_id }],
      ["open_reorder_form", { supplier_id: me.supplier, products: [{ product_id: me.product }, { product_id }] }],
      ["record_stock_movement", { product_id, kind: "received", quantity: 5 }],
      ["record_stock_counts", { counts: [{ product_id, counted: 0 }] }],
      ["save_draft_order", { supplier_id, lines: [{ product_id: me.product, quantity: 1 }] }],
      ["save_draft_order", { supplier_id: me.supplier, lines: [{ product_id, quantity: 1 }] }],
      ["save_draft_order", { supplier_id: me.supplier, lines: [{ product_id: me.product, quantity: 1 }, { product_id, quantity: 1 }] }],
      ["save_products", { products: [{ product_id, name: "Taken over" }] }],
      ["save_products", { products: [{ product_id: me.product, supplier_id, unit_cost: 1 }] }],
      ["save_supplier", { supplier_id, phone: "000" }],
    ];
    const real = attacks(them.product, them.supplier);
    const fake = attacks(NOBODY, NOBODY);
    for (const [i, [tool, args]] of real.entries()) {
      const answer = async (a: object) => {
        const { result } = await callConfirmed(tool, a, me.user.token);
        expect(result.isError, `${tool}: ${JSON.stringify(result)}`).toBe(true);
        return (result.content[0].text as string).replaceAll(/\b(\d+)\b/g, (n) => ([them.product, them.supplier, NOBODY].includes(Number(n)) ? "ID" : n));
      };
      await runInDurableObject(userState(me.user), (_i, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));
      const [text, invented] = await Promise.all([answer(args), answer(fake[i][1])]);
      expect(text, tool).toMatch(/Your company has no (product|supplier) ID/);
      expect(text, tool).toBe(invented);
    }
    // A filter isn't an error, just an empty list.
    expect((await callTool("list_purchase_orders", { supplier_id: them.supplier }, me.user.token)).result.structuredContent).toMatchObject({ orders: [], matching: 0 });
    expect(await stockOf(them.user.orgId)).toEqual(before.theirs);
    expect(await stockOf(me.user.orgId)).toEqual(before.mine);
  });
});

it("changing PO-1001 in one company leaves the other's PO-1001 alone", async () => {
  const [grocery, papers] = sides;
  const before = await stockOf(grocery.user.orgId);
  const { result } = await callTool("receive_delivery", { order_number: "PO-1001" }, papers.user.token);
  expect(result.structuredContent.order.state).toBe("received");
  expect(await stockOf(grocery.user.orgId)).toEqual(before);
});

it("each company counts its own order numbers", async () => {
  const number = async ({ user, supplier, product }: Side) => (await callTool("save_draft_order", { supplier_id: supplier, lines: [{ product_id: product, quantity: 1 }] }, user.token)).result.structuredContent.order.order_number;
  // The grocery sample has 4 orders and the stationer's has 2.
  expect(await Promise.all(sides.map(number))).toEqual(["PO-1005", "PO-1003"]);
});

it("even the owner role, which row-level security doesn't stop, can't join rows of two companies", async () => {
  const [me, them] = sides;
  const org = me.user.orgId;
  const crossed: [string, unknown[]][] = [
    ["INSERT INTO supplier_products (org_id, supplier_id, product_id) VALUES ($1, $2, $3)", [org, them.supplier, me.product]],
    ["INSERT INTO supplier_products (org_id, supplier_id, product_id) VALUES ($1, $2, $3)", [org, me.supplier, them.product]],
    ["INSERT INTO purchase_orders (org_id, po_number, supplier_id, created_by) VALUES ($1, 9001, $2, 'x')", [org, them.supplier]],
    ["INSERT INTO purchase_order_lines (org_id, po_number, product_id, line_no, quantity) VALUES ($1, 1001, $2, 9, 1)", [org, them.product]],
    ["INSERT INTO stock_movements (org_id, product_id, quantity, reason, created_by) VALUES ($1, $2, 1, 'received', 'x')", [org, them.product]],
  ];
  await withOwnerDb(async (db) => {
    for (const [sql, params] of crossed) await expect(db.query(sql, params), sql).rejects.toThrow(/violates foreign key constraint/);
  });
});
