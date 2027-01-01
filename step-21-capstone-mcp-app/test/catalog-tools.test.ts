import { beforeAll, describe, expect, it } from "vitest";
import { SAMPLES } from "../db/seed/samples";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { giveSample, stockOf } from "./sample";
import { joinAsStaff, refusal, use, useConfirmed } from "./use-tools";

// Products and suppliers, over MCP, from an empty company on. Keeping companies
// apart is in test/tenancy/inventory.test.ts.

describe("products and suppliers", () => {
  let boss: TestUser; // an empty company, as after a sign-up
  let worker: TestUser;
  beforeAll(async () => {
    boss = await signUpTestUser("New shop");
    worker = await joinAsStaff("New worker", boss);
  }, 120_000);

  it("an empty company says what to do first", async () => {
    expect((await callTool("show_stock", {}, boss.token)).result.content[0].text).toContain("A manager can add them with save_products");
    expect((await callTool("list_suppliers", {}, boss.token)).result.content[0].text).toContain("A manager can add them with save_supplier");
  });

  it("staff can't save either", async () => {
    expect(await refusal(worker, "save_supplier", { name: "X Traders" })).toMatch(/^403 Forbidden/);
    expect(await refusal(worker, "save_products", { products: [{ name: "X", unit: "piece" }] })).toMatch(/^403 Forbidden/);
  });

  it("adds without a question, asks before overwriting, and sending the same again changes nothing", async () => {
    const added = await use(boss, "save_supplier", { name: "City Traders", phone: "+92 300 0000000", visit_day: "friday", lead_days: 1 });
    expect(added).toMatchObject({ added: true, supplier: { visit_day: "friday", active: true, products: 0 } });
    const { supplier_id } = added.supplier;
    expect((await use(boss, "save_supplier", { name: "city traders", visit_day: "friday" })).added).toBe(false);

    const first = (await callTool("save_supplier", { supplier_id, phone: "0311 1111111" }, boss.token)).result;
    expect(first.content[0].text).toMatch(/^NOT DONE YET[\s\S]*phone: \+92 300 0000000 becomes 0311 1111111/);
    expect((await use(boss, "list_suppliers")).suppliers[0].phone).toBe("+92 300 0000000");
    expect((await useConfirmed(boss, "save_supplier", { supplier_id, phone: "0311 1111111" })).supplier).toMatchObject({ phone: "0311 1111111", visit_day: "friday" });

    const products = [
      { name: "Soap", size: "100 g", unit: "piece", category: "Care", reorder_point: 10, supplier_id, unit_cost: 95, pack_size: 12 },
      { name: "Soap", size: "200 g", unit: "piece", category: "care", code: "S-200" },
      { name: "Sugar", unit: "kg" },
    ];
    expect((await use(boss, "save_products", { products })).products.map((p: any) => p.result)).toEqual(["added", "added", "added"]);
    expect((await use(boss, "save_products", { products })).products.map((p: any) => p.result)).toEqual(["unchanged", "unchanged", "unchanged"]);
    const stock = (await use(worker, "show_stock")).products;
    expect(stock.map((p: any) => [p.name, p.size, p.category, p.on_hand, p.supplier])).toEqual([["Soap", "100 g", "Care", 0, "City Traders"], ["Soap", "200 g", "Care", 0, null], ["Sugar", "", null, 0, null]]);

    const soap = stock[0].product_id;
    const change = { products: [{ product_id: soap, reorder_point: 15, supplier_id, unit_cost: 99 }, { name: "Salt", unit: "packet" }] };
    const asked = (await callTool("save_products", change, boss.token)).result;
    expect(asked.content[0].text).toMatch(/Change 1 saved product and add 1 new:\n- Soap, 100 g: reorder point 10 becomes 15; cost from supplier \d+ 95 becomes 99/);
    expect((await useConfirmed(boss, "save_products", change)).products.map((p: any) => p.result)).toEqual(["changed", "added"]);
    expect((await use(boss, "show_stock", { search: "100 g" })).products[0]).toMatchObject({ reorder_point: 15, unit: "piece", category: "Care" });
  });

  it("a second supplier doesn't take over as the preferred one unless asked to", async () => {
    const { supplier: second } = await use(boss, "save_supplier", { name: "Second Traders" });
    const [soap] = (await use(boss, "show_stock", { search: "100 g" })).products;
    const line = { product_id: soap.product_id, supplier_id: second.supplier_id, unit_cost: 90 };
    await use(boss, "save_products", { products: [line] });
    expect((await use(boss, "show_stock", { search: "100 g" })).products[0].supplier).toBe("City Traders");
    await useConfirmed(boss, "save_products", { products: [{ ...line, make_preferred: true }] });
    expect((await use(boss, "show_stock", { search: "100 g" })).products[0].supplier).toBe("Second Traders");
  });

  it("refuses a name or code that is taken, and what is retired can't be ordered", async () => {
    const [small, large] = (await use(boss, "show_stock", { search: "soap" })).products;
    expect(await refusal(boss, "save_products", { products: [{ product_id: small.product_id, size: "200 g" }] })).toMatch(/already has one of these codes, or the same name and size. Nothing was changed/);
    expect(await refusal(boss, "save_products", { products: [{ product_id: small.product_id, code: "s-200" }] })).toContain("already has one of these codes");
    expect(await refusal(boss, "save_products", { products: [{ name: "Pepper" }] })).toMatch(/products\[0\].*needs a name and a unit/);

    await useConfirmed(boss, "save_products", { products: [{ product_id: large.product_id, active: false }] });
    expect((await use(boss, "show_stock", { search: "soap" })).matching).toBe(1);
    const [{ supplier_id }] = (await use(boss, "list_suppliers")).suppliers;
    expect(await refusal(worker, "save_draft_order", { supplier_id, lines: [{ product_id: large.product_id, quantity: 1 }] })).toContain("isn't used any more");
    await useConfirmed(boss, "save_supplier", { supplier_id, active: false });
    expect(await refusal(worker, "save_draft_order", { supplier_id, lines: [{ product_id: small.product_id, quantity: 1 }] })).toContain("isn't used any more");
  });
});

describe("the sample data", () => {
  it("is refused by a company that has products already, which stays as it was", async () => {
    const who = await signUpTestUser("Seeded");
    await giveSample(who, "stationery");
    const before = await stockOf(who.orgId);
    expect(before.products).toHaveLength(SAMPLES.stationery.products.length);
    await expect(giveSample(who, "grocery")).rejects.toThrow(/only for an empty company/);
    expect(await stockOf(who.orgId)).toEqual(before);
  });
});
