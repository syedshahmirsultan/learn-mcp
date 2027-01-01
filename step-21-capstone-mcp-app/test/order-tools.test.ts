import { beforeAll, describe, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { giveSample, idsOf } from "./sample";
import { joinAsStaff, refusal, use, useConfirmed } from "./use-tools";

// Purchase orders, over MCP, on the grocery sample. The expected figures are worked out by
// hand from db/seed/samples.ts, not by our own queries. Keeping companies apart
// is in test/tenancy/inventory.test.ts.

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
const onHand = async (name: string) => (await use(shop, "list_stock_movements", { product_id: id[name] })).product.on_hand;
const draft = async (lines: object[], more: object = {}) => (await use(helper, "save_draft_order", { supplier_id: supplier["Noor Distributors"], lines, ...more })).order;

describe("a purchase order from draft to delivery", () => {
  it("a draft copies the saved cost, can be rewritten, and orders nothing", async () => {
    const before = await use(shop, "show_stock", { search: "ironing" });
    const first = await draft([{ product_id: id["Ironing spray"], quantity: 12 }, { product_id: id["Hand soap"], quantity: 24, unit_cost: 90.5 }], { notes: "Ask for fresh stock" });
    expect(first).toMatchObject({ state: "draft", currency: "PKR", supplier_phone: "000-1000001", total: 7092, late: false }); // 12 x 410 + 24 x 90.50
    expect(first.items.map((i: any) => i.unit_cost)).toEqual([410, 90.5]);
    const second = (await use(shop, "save_draft_order", { order_number: first.order_number, supplier_id: supplier["Noor Distributors"], lines: [{ product_id: id["Ironing spray"], quantity: 6 }, { product_id: id["Basmati rice"], quantity: 2 }] })).order;
    expect(second).toMatchObject({ order_number: first.order_number, lines: 2, total: 2460, lines_without_cost: 1, notes: null }); // Noor doesn't sell rice: no cost
    expect((await use(shop, "show_stock", { search: "ironing" })).products).toEqual(before.products);
  });

  it("only a manager places it, after a confirmation, and placing it twice changes nothing", async () => {
    const { order_number } = await draft([{ product_id: id["Ironing spray"], quantity: 12 }]);
    expect(await refusal(helper, "place_purchase_order", { order_number })).toMatch(/^403 Forbidden/);
    const first = (await callTool("place_purchase_order", { order_number }, shop.token)).result;
    expect(first.content[0].text).toMatch(/^NOT DONE YET[\s\S]*Noor Distributors, phone 000-1000001[\s\S]*Total: 4,920\.00 PKR/);
    expect((await use(shop, "show_purchase_order", { order_number })).order.state).toBe("draft");

    const { order } = await useConfirmed(shop, "place_purchase_order", { order_number });
    expect(order).toMatchObject({ state: "placed", late: false });
    // Noor takes one day, counted from today in Karachi.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
    expect(order.expected_on).toBe(new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10));
    expect(await use(shop, "place_purchase_order", { order_number })).toMatchObject({ order: { placed_at: order.placed_at } });
    expect((await use(shop, "show_stock", { search: "ironing" })).products[0].on_order).toBe(12);
    expect(await refusal(helper, "save_draft_order", { order_number, supplier_id: supplier["Noor Distributors"], lines: [{ product_id: id.Shampoo, quantity: 1 }] })).toContain("is placed, and only a draft can be changed");
  });

  it("is received in parts, never more than is missing, and not twice", async () => {
    const product_id = id["Cooking oil"];
    const start = await onHand("Cooking oil");
    const args = { order_number: "PO-1002" }; // the sample's: 25 oil, 10 came; 24 biscuits, all came
    expect(await refusal(helper, "receive_delivery", { ...args, lines: [{ product_id, quantity: 16 }] })).toMatch(/Only 15 of product .* still to come/);
    expect(await refusal(helper, "receive_delivery", { ...args, lines: [{ product_id: id["Black tea"], quantity: 1 }] })).toContain("isn't on PO-1002");
    const part = (await use(helper, "receive_delivery", { ...args, lines: [{ product_id, quantity: 5 }] })).order;
    expect(part).toMatchObject({ state: "partly_received", late: true });
    expect(part.items[0]).toMatchObject({ received: 15, outstanding: 10 });

    // Both people press at once: the goods come in once.
    const both = await Promise.all([helper, shop].map((who) => callTool("receive_delivery", args, who.token)));
    expect(both.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(both.find((r) => r.result.isError)!.result.content[0].text).toContain("has been received already");
    expect(await onHand("Cooking oil")).toBe(start + 15);
    expect((await use(shop, "show_purchase_order", args)).order).toMatchObject({ state: "received", late: false });
    expect(await refusal(shop, "cancel_purchase_order", args)).toContain("nothing left to cancel");
  });

  it("is cancelled by a manager, for good, and what came stays", async () => {
    const { order_number } = await draft([{ product_id: id.Shampoo, quantity: 10 }]);
    expect(await refusal(helper, "receive_delivery", { order_number })).toContain("still a draft");
    await useConfirmed(shop, "place_purchase_order", { order_number });
    const start = await onHand("Shampoo");
    await use(helper, "receive_delivery", { order_number, lines: [{ product_id: id.Shampoo, quantity: 4 }] });
    expect(await refusal(helper, "cancel_purchase_order", { order_number })).toMatch(/^403 Forbidden/);
    expect((await useConfirmed(shop, "cancel_purchase_order", { order_number })).order.state).toBe("cancelled");
    expect(await onHand("Shampoo")).toBe(start + 4);
    expect((await use(shop, "show_stock", { search: "shampoo" })).products[0].on_order).toBe(0);
    expect(await refusal(shop, "place_purchase_order", { order_number })).toContain("was cancelled");
    expect(await refusal(helper, "receive_delivery", { order_number })).toContain("cancelled");
  });

  it("two drafts saved at once get two numbers", async () => {
    const both = await Promise.all([1, 2, 3].map(() => draft([{ product_id: id.Shampoo, quantity: 1 }])));
    expect(new Set(both.map((o) => o.order_number)).size).toBe(3);
  });

  it("refuses a day in the past", async () => {
    expect(await refusal(helper, "save_draft_order", { supplier_id: supplier["Noor Distributors"], expected_on: "2020-01-01", lines: [{ product_id: id.Shampoo, quantity: 1 }] })).toContain("in the past");
  });

  it("the list can show only what is open, late, a draft, or one supplier's", async () => {
    const other = await signUpTestUser("List owner");
    await giveSample(other, "grocery");
    const ids = await idsOf(other.orgId);
    const numbers = async (args: object) => (await use(other, "list_purchase_orders", args)).orders.map((o: any) => o.order_number);
    expect(await numbers({})).toEqual(["PO-1004", "PO-1003", "PO-1002", "PO-1001"]);
    expect(await numbers({ show: "open" })).toEqual(["PO-1002"]);
    expect(await numbers({ show: "late" })).toEqual(["PO-1002"]);
    expect(await numbers({ show: "draft" })).toEqual(["PO-1003"]);
    expect(await numbers({ show: "received" })).toEqual(["PO-1001"]);
    expect(await numbers({ show: "cancelled" })).toEqual(["PO-1004"]);
    expect(await numbers({ supplier_id: ids.suppliers["Noor Distributors"] })).toEqual(["PO-1003", "PO-1001"]);
    const page = await use(other, "list_purchase_orders", { limit: 3 });
    expect(page).toMatchObject({ matching: 4, currency: "PKR" });
    expect(await numbers({ limit: 3, cursor: page.nextCursor })).toEqual(["PO-1001"]);
  });
});

