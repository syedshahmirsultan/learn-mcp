import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callTool } from "./rpc";
import { giveSample, idsOf } from "./sample";
import { joinAsStaff, refusal, use } from "./use-tools";

// Seeing and recording stock, over MCP, on the grocery sample. The expected figures are worked out by
// hand from db/seed/samples.ts, not by our own queries. Keeping companies apart
// is in test/tenancy/inventory.test.ts.

let shop: TestUser; // the owner, a manager
let helper: TestUser; // staff
let id: Record<string, number>; // product_id by name

beforeAll(async () => {
  shop = await signUpTestUser("Shop owner");
  helper = await joinAsStaff("Shop helper", shop);
  await giveSample(shop, "grocery");
  ({ products: id } = await idsOf(shop.orgId));
}, 300_000);
const onHand = async (name: string) => (await use(shop, "list_stock_movements", { product_id: id[name] })).product.on_hand;

describe("seeing the stock", () => {
  it("on hand is the sum of the movements, and low is at or below the reorder point", async () => {
    const { products, matching, low, nextCursor } = await use(helper, "show_stock");
    const by = Object.fromEntries(products.map((p: any) => [p.name, p]));
    expect([matching, products.length, nextCursor]).toEqual([9, 9, null]);
    // Counted, minus what went out, plus what came for an order.
    expect(Object.fromEntries(products.map((p: any) => [p.name, p.on_hand]))).toEqual({
      "Ball pens": 14,
      "Basmati rice": 44, // 62.5 - 18.5
      "Black tea": 21, // 30 - 9
      "Cooking oil": 28, // 45 - 27 + 10
      "Dish soap": 18, // 20 - 2
      "Glucose biscuits": 64, // 40 + 24
      "Hand soap": 19, // 60 - 41
      "Ironing spray": 0, // 7 - 7
      Shampoo: 30, // 18 + 12
    });
    expect(low).toBe(2);
    expect(products.filter((p: any) => p.low).map((p: any) => p.name)).toEqual(["Hand soap", "Ironing spray"]);
    expect(by["Cooking oil"]).toMatchObject({ on_order: 15, supplier: "Chaman Foods", category: "Groceries", reorder_point: 20 }); // 25 ordered, 10 came
    expect(by["Ironing spray"].on_order).toBe(0); // only in a draft
    expect(by["Basmati rice"].on_order).toBe(0); // cancelled
    expect(by["Ball pens"]).toMatchObject({ reorder_point: null, low: false }); // no reorder point is not zero
    expect(by["Hand soap"].last_counted).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("filters, and takes a % as a letter like any other", async () => {
    const names = async (args: object) => (await use(helper, "show_stock", args)).products.map((p: any) => p.name);
    expect(await names({ search: "SOAP" })).toEqual(["Dish soap", "Hand soap"]);
    expect(await names({ search: "tea-450" })).toEqual(["Black tea"]);
    expect(await names({ category: "household" })).toEqual(["Dish soap", "Ironing spray"]);
    expect(await names({ low_only: true })).toEqual(["Hand soap", "Ironing spray"]);
    expect(await names({ search: "%" })).toEqual([]);
  });

  it("pages through everything once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await use(helper, "show_stock", { limit: 4, ...(cursor && { cursor }) });
      expect(page.matching).toBe(9);
      seen.push(...page.products.map((p: any) => p.name));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(9);
    expect(new Set(seen).size).toBe(9);
    expect(await refusal(helper, "show_stock", { cursor: "bm90LWpzb24" })).toContain("cursor can't be used");
  });
});

describe("recording stock", () => {
  it("adds and takes away, says who did it, and keeps every row", async () => {
    const product_id = id["Black tea"];
    expect(await use(helper, "record_stock_movement", { product_id, kind: "received", quantity: 5 })).toMatchObject({ before: 21, on_hand: 26 });
    expect(await use(helper, "record_stock_movement", { product_id, kind: "damaged", quantity: 1, note: "Torn" })).toMatchObject({ before: 26, on_hand: 25 });
    const { movements, product } = await use(shop, "list_stock_movements", { product_id, limit: 2 });
    expect(product.on_hand).toBe(25);
    expect(movements).toMatchObject([
      { quantity: -1, reason: "damaged", note: "Torn", by: "Shop helper" },
      { quantity: 5, reason: "received", by: "Shop helper" },
    ]);
  });

  it("doesn't let more go out than there is, even when two people try at once", async () => {
    const product_id = id["Ball pens"];
    expect(await refusal(helper, "record_stock_movement", { product_id, kind: "issued", quantity: 15 })).toMatch(/Only 14 on hand.*record_stock_counts first/s);
    const both = await Promise.all([helper, shop].map((who) => callTool("record_stock_movement", { product_id, kind: "issued", quantity: 10 }, who.token)));
    expect(both.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(await onHand("Ball pens")).toBe(4);
  });

  it("a count sets the figure, keeps the difference, and can be sent twice", async () => {
    const counts = [{ product_id: id["Dish soap"], counted: 11 }, { product_id: id["Basmati rice"], counted: 40.25 }];
    const first = await use(helper, "record_stock_counts", { counts });
    expect(first.counts.map((c: any) => [c.before, c.on_hand, c.difference])).toEqual([[18, 11, -7], [44, 40.25, -3.75]]);
    const again = await use(helper, "record_stock_counts", { counts });
    expect(again.counts.map((c: any) => c.difference)).toEqual([0, 0]);
    expect(await onHand("Basmati rice")).toBe(40.25);
  });

  it("one unknown product undoes the whole call", async () => {
    const text = await refusal(helper, "record_stock_counts", { counts: [{ product_id: id.Shampoo, counted: 1 }, { product_id: 999_999_999, counted: 1 }] });
    expect(text).toMatch(/has no product 999999999.*Nothing was changed/);
    expect(await onHand("Shampoo")).toBe(30);
  });

  it("the server itself can't change, delete or backdate a movement", async () => {
    const ctx = { orgId: shop.orgId, placement: { tier: "shared" } } as const;
    for (const sql of [
      "UPDATE stock_movements SET quantity = 1",
      "DELETE FROM stock_movements",
      "INSERT INTO stock_movements (org_id, product_id, quantity, reason, created_by, created_at) VALUES ('x', 1, 1, 'received', 'x', now())",
    ]) {
      await expect(forTenant(ctx, (db) => db.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });
});

describe("a name that isn't one of the company's", () => {
  it("a person who left is not named in the history", async () => {
    const leaver = await joinAsStaff("Leaver", shop);
    const product_id = id["Glucose biscuits"];
    await use(leaver, "record_stock_movement", { product_id, kind: "issued", quantity: 1 });
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(leaver.userId, shop.orgId).run();
    const { movements } = await use(shop, "list_stock_movements", { product_id, limit: 1 });
    expect(movements[0].by).toBe("someone who isn't in the company now");
    expect(await withOwnerDb(async (db) => (await db.query("SELECT created_by FROM stock_movements WHERE org_id = $1 ORDER BY movement_id DESC LIMIT 1", [shop.orgId])).rows[0].created_by)).toBe(leaver.userId);
  });
});
