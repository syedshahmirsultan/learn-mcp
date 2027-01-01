import { beforeAll, describe, expect, it } from "vitest";
import { suggest } from "../src/inventory/reorder";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { giveSample, idsOf, stockOf } from "./sample";
import { joinAsStaff, refusal, use, useConfirmed } from "./use-tools";

// The tools that exist for a screen: show_dashboard and open_reorder_form, and
// what an order's card may offer. The expected figures are worked out by hand
// from db/seed/samples.ts, not by our own queries.

let shop: TestUser; // the owner, a manager
let helper: TestUser; // staff
let id: Record<string, number>; // product_id by name
let supplier: Record<string, number>;

beforeAll(async () => {
  shop = await signUpTestUser("Shop owner");
  helper = await joinAsStaff("Shop helper", shop);
  await giveSample(shop, "grocery");
  ({ products: id, suppliers: supplier } = await idsOf(shop.orgId));
}, 300_000);

describe("show_dashboard", () => {
  it("the overview: value, low items, old counts, open and late orders, and what is used most", async () => {
    const d = await use(helper, "show_dashboard");
    expect(d).toMatchObject({ currency: "PKR", days: 30, low_list: null, open_order_list: null });
    expect(Object.fromEntries(d.cards.map((c: any) => [c.name, c.value]))).toEqual({
      // 19x95 + 30x320 + 0x410 + 18x265 + 21x780 + 28x545 + 64x110 + 44x340 + 14x25
      stock_value: 70_165,
      low_items: 2, // hand soap and ironing spray
      not_counted: 5, // the five that were counted 12 days ago
      open_orders: 1, // PO-1002: PO-1001 has all come, 1003 is a draft, 1004 is cancelled
      late_orders: 1, // and it was expected two days ago
    });
    expect(d.most_used.map((p: any) => [p.name, p.quantity, p.unit])).toEqual([
      ["Hand soap", 41, "piece"],
      ["Cooking oil", 27, "packet"],
      ["Basmati rice", 18.5, "kg"],
      ["Black tea", 9, "packet"],
      ["Ironing spray", 7, "bottle"],
    ]);
  });

  it("only what was asked for, with lists that say how many there are", async () => {
    const d = await use(helper, "show_dashboard", { show: ["stock_value", "low_list", "open_order_list"] });
    expect(d.cards.map((c: any) => c.name)).toEqual(["stock_value"]);
    expect(d.most_used).toBeNull();
    expect(d.low_list).toMatchObject({ total: 2, products: [{ name: "Hand soap" }, { name: "Ironing spray" }] });
    expect(d.open_order_list).toMatchObject({ total: 1, orders: [{ order_number: "PO-1002", state: "partly_received", late: true }] });
  });

  it("what to count next: the closest to running out first, and a count takes it off the list", async () => {
    const list = async () => (await use(helper, "show_dashboard", { show: ["count_list"] })).count_list;
    const due = await list();
    // Counted 12 days ago: 0 of 6, 19 of 24, 18 of 8, 30 of 10, and pens without a reorder point.
    expect(due.products.map((p: any) => p.name)).toEqual(["Ironing spray", "Hand soap", "Dish soap", "Shampoo", "Ball pens"]);
    expect(due.total).toBe(5);
    await use(helper, "record_stock_counts", { counts: [{ product_id: id["Ironing spray"], counted: 0 }] });
    expect(await list()).toMatchObject({ total: 4, products: [{ name: "Hand soap" }, {}, {}, {}] });
  });

  it("a company with nothing in it gets zeros, not an error", async () => {
    const empty = await signUpTestUser("Empty shop");
    const d = await use(empty, "show_dashboard");
    expect(d.cards.map((c: any) => c.value)).toEqual([0, 0, 0, 0, 0]);
    expect(d).toMatchObject({ currency: null, most_used: [] });
    expect(await refusal(empty, "open_reorder_form", {})).toContain("no supplier to order from yet");
  });
});

describe("open_reorder_form", () => {
  it("suggests up to twice the reorder point, less what is on order, in full packs", () => {
    const p = { on_hand: 19, on_order: 0, reorder_point: 24, pack_size: 12 };
    expect(suggest(p)).toBe(36); // 29 are needed: three packs
    expect(suggest({ ...p, on_order: 24 })).toBe(12); // 5 are needed
    expect(suggest({ ...p, on_order: 29 })).toBeNull();
    expect(suggest({ ...p, reorder_point: null })).toBeNull();
    expect(suggest({ on_hand: 0.1 + 0.2, on_order: 0, reorder_point: 0.15, pack_size: 1 })).toBeNull(); // 0.30000000000000004
  });

  it("without arguments: what is low, from the supplier with the most of it, and it saves nothing", async () => {
    const before = await stockOf(shop.orgId);
    const r = await use(helper, "open_reorder_form");
    expect(r.supplier).toMatchObject({ name: "Noor Distributors", phone: "000-1000001", visit_day: "tuesday", lead_days: 1 });
    expect(r.lines).toEqual([
      { product_id: id["Hand soap"], quantity: 36 },
      { product_id: id["Ironing spray"], quantity: 12 },
    ]);
    expect(r.products.map((p: any) => p.name).sort()).toEqual(["Ball pens", "Dish soap", "Hand soap", "Ironing spray", "Shampoo"]);
    expect(r.suppliers.map((s: any) => [s.name, s.low])).toEqual([["Noor Distributors", 2], ["Chaman Foods", 0], ["Madina Grain House", 0]]);
    expect(r).toMatchObject({ currency: "PKR", drafts: ["PO-1003"], without_supplier: 0 });
    expect(await stockOf(shop.orgId)).toEqual(before);
  });

  it("for products the user named: from whoever sells the first one, in the quantity they said", async () => {
    const rice = id["Basmati rice"];
    expect(await use(helper, "open_reorder_form", { products: [{ product_id: rice }] })).toMatchObject({ supplier: { name: "Madina Grain House" }, lines: [{ product_id: rice, quantity: 6 }] }); // 2x25 - 44
    const oil = await use(helper, "open_reorder_form", { products: [{ product_id: id["Cooking oil"] }] });
    expect(oil).toMatchObject({ supplier: { name: "Chaman Foods" }, lines: [{ quantity: 5 }] }); // 28 and 15 on order is enough, so one pack
    expect(oil.products.find((p: any) => p.name === "Cooking oil")).toMatchObject({ suggested: null, unit_cost: 545, on_order: 15 });
    // Noor doesn't sell rice: it stays on the form, without a cost.
    const noor = await use(helper, "open_reorder_form", { supplier_id: supplier["Noor Distributors"], products: [{ product_id: rice, quantity: 2.5 }] });
    expect(noor.lines).toEqual([{ product_id: rice, quantity: 2.5 }]);
    expect(noor.products[0]).toMatchObject({ product_id: rice, unit_cost: null, pack_size: 1 });
  });

  it("says no to a product or supplier the company doesn't have, or no longer uses", async () => {
    expect(await refusal(helper, "open_reorder_form", { products: [{ product_id: 999_999_999 }] })).toContain("no product 999999999");
    expect(await refusal(helper, "open_reorder_form", { supplier_id: 999_999_999 })).toContain("no supplier 999999999");
    await useConfirmed(shop, "save_supplier", { supplier_id: supplier["Madina Grain House"], active: false });
    expect(await refusal(helper, "open_reorder_form", { supplier_id: supplier["Madina Grain House"] })).toContain("isn't used any more");
    expect((await use(helper, "open_reorder_form")).suppliers).toHaveLength(2);
  });
});

describe("what an order's card offers", () => {
  it("depends on the role and the state", async () => {
    const actions = async (who: TestUser, order_number: string) => (await use(who, "show_purchase_order", { order_number })).actions;
    expect(await actions(shop, "PO-1003")).toEqual(["place", "cancel"]); // a draft
    expect(await actions(helper, "PO-1003")).toEqual([]);
    expect(await actions(shop, "PO-1002")).toEqual(["receive", "cancel"]); // partly received
    expect(await actions(helper, "PO-1002")).toEqual(["receive"]);
    for (const over of ["PO-1001", "PO-1004"]) expect(await actions(shop, over)).toEqual([]); // received, cancelled
  });

  it("the question before placing is an answer a screen can read, and nothing has happened yet", async () => {
    const args = { order_number: "PO-1003" };
    const { result } = await callTool("place_purchase_order", args, shop.token);
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toMatch(/^NOT DONE YET/);
    expect(result.structuredContent).toMatchObject({ confirmation_required: true, word: "PO-1003", summary: expect.stringContaining("Noor Distributors") });
    expect((await use(shop, "show_purchase_order", args)).order.state).toBe("draft");
    // The screen sends the token back with the same arguments, after the user's yes.
    const { confirmation_token } = result.structuredContent;
    expect(await use(shop, "place_purchase_order", { ...args, confirmation_token })).toMatchObject({ order: { state: "placed" }, actions: ["receive", "cancel"] });
  });
});
