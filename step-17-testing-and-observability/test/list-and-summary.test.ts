import { describe, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// list_orders and get_sales_summary, called over MCP as a signed-in user
// whose company has a copy of the demo data (119 orders in 2025, revenue
// 1,127,970).

let seeded: Promise<TestUser> | undefined;
const user = () =>
  (seeded ??= signUpTestUser("Paging tester").then(async (u) => {
    await seedDemoInto(u.orgId);
    return u;
  }));

const list = async (args: object) => (await callTool("list_orders", args, (await user()).token)).result;
const summary = async (args: object) => (await callTool("get_sales_summary", args, (await user()).token)).result;

describe("list_orders", () => {
  it("returns a page, newest first, with totals for every matching order", async () => {
    const res = await list({});
    const { orders, nextCursor, matching } = res.structuredContent;
    expect(orders).toHaveLength(20);
    expect(matching).toEqual({ orders: 119, revenue: 1127970 });
    expect(nextCursor).toEqual(expect.any(String));
    const dates = orders.map((o: any) => o.order_date);
    expect([...dates].sort().reverse()).toEqual(dates);
    expect(orders[0]).toEqual({
      order_no: expect.any(String),
      order_date: "2025-12-26",
      customer: expect.any(String),
      city: expect.any(String),
      products: expect.any(String),
      lines: expect.any(Number),
      units: expect.any(Number),
      total: expect.any(Number),
    });
    expect(res.content[0].text).toContain("119 matching orders");
  });

  it("pages through every order exactly once with the cursor", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await list({ limit: 50, ...(cursor ? { cursor } : {}) });
      expect(res.isError).toBeUndefined();
      seen.push(...res.structuredContent.orders.map((o: any) => o.order_no));
      cursor = res.structuredContent.nextCursor ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(119);
    expect(new Set(seen).size).toBe(119);
  });

  it("filters by date range, customer and product, and the totals follow the filters", async () => {
    const q1 = await list({ from: "2025-01-01", to: "2025-03-31", limit: 50 });
    for (const o of q1.structuredContent.orders) {
      expect(o.order_date >= "2025-01-01" && o.order_date <= "2025-03-31").toBe(true);
    }
    expect(q1.structuredContent.matching.orders).toBe(q1.structuredContent.orders.length);

    // The best customer (answer_business_question): 9 orders, 128,640.
    const mariam = await list({ customer: "MARIAM" });
    expect(mariam.structuredContent.matching).toEqual({ orders: 9, revenue: 128640 });
    for (const o of mariam.structuredContent.orders) expect(o.customer).toBe("Mariam Javed");

    const tea = await list({ product: "green tea", limit: 50 });
    expect(tea.structuredContent.matching.orders).toBeGreaterThan(0);
    for (const o of tea.structuredContent.orders) expect(o.products).toMatch(/Green Tea/);
  });

  it("treats % and _ in the search text as plain characters", async () => {
    const res = await list({ customer: "%%" });
    expect(res.structuredContent.matching.orders).toBe(0);
  });

  it("refuses a cursor from a different search, or one that isn't a cursor", async () => {
    const first = await list({ customer: "mariam", limit: 2 });
    const cursor = first.structuredContent.nextCursor;
    const other = await list({ customer: "ayesha", cursor });
    expect(other.isError).toBe(true);
    expect(other.content[0].text).toContain("different filters");
    const junk = await list({ cursor: "not-a-cursor" });
    expect(junk.isError).toBe(true);
  });

  it("returns clear errors for bad dates and limits", async () => {
    const token = (await user()).token;
    for (const [args, message] of [
      [{ from: "March 2025" }, "YYYY-MM-DD"],
      [{ from: "2025-06-01", to: "2025-01-01" }, "is after"],
      [{ limit: 500 }, "at most 50"],
      [{ customer: "x" }, "at least 2 characters"],
    ] as const) {
      const res = (await callTool("list_orders", args, token)).result;
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.content[0].text).toContain(message);
    }
  });
});

describe("get_sales_summary", () => {
  it("by month: 12 months that add up to the year's revenue", async () => {
    const res = await summary({ groupBy: "month" });
    const rows = res.structuredContent.rows as { revenue: number }[];
    expect(rows).toHaveLength(12);
    expect(rows[0]).toEqual({ month: "2025-01", orders: 8, revenue: 74800 });
    expect(rows.reduce((sum, r) => sum + r.revenue, 0)).toBe(1127970);
    expect(res.structuredContent).toMatchObject({ total: { orders: 119, revenue: 1127970 }, groups: 12 });
  });

  it("by customer: the best customer first", async () => {
    const res = await summary({ groupBy: "customer", limit: 3 });
    expect(res.structuredContent.rows[0]).toEqual({ customer: "Mariam Javed", city: "Islamabad", orders: 9, revenue: 128640 });
  });

  it("by product, top rows only, with the number of products", async () => {
    const res = await summary({ groupBy: "product", limit: 3 });
    expect(res.structuredContent.rows).toHaveLength(3);
    expect(res.structuredContent.rows[0]).toEqual({
      product: "Shipping Boxes Medium (25)",
      category: "Packaging",
      units: 64,
      revenue: 144000,
    });
    expect(res.structuredContent.groups).toBeGreaterThan(3);
    expect(res.content[0].text).toContain(`Showing 3 of ${res.structuredContent.groups} products`);
  });

  it("by customer for a date range", async () => {
    const res = await summary({ groupBy: "customer", from: "2025-07-01", to: "2025-12-31" });
    const sum = res.structuredContent.rows.reduce((s: number, r: any) => s + r.revenue, 0);
    expect(sum).toBeLessThanOrEqual(res.structuredContent.total.revenue);
    expect(res.structuredContent.total.revenue).toBeLessThan(1127970);
  });

  it("says when a range has no orders", async () => {
    const res = await summary({ groupBy: "month", from: "2024-01-01", to: "2024-12-31" });
    expect(res.structuredContent).toMatchObject({ total: { orders: 0, revenue: 0 }, groups: 0, rows: [] });
    expect(res.content[0].text).toContain("No orders in this date range");
  });
});
