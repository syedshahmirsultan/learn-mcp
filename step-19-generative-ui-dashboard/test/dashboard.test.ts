import { beforeAll, describe, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// show_dashboard over /mcp, on the demo data (2025): the same figures as the
// tools it shares its queries with, and no way to ask for anything else.

let ana: TestUser;
let newcomer: TestUser; // a company with no sales and no settings
beforeAll(async () => {
  [ana, newcomer] = await Promise.all([signUpTestUser("Ana (dashboard)"), signUpTestUser("New (dashboard)")]);
  await seedDemoInto(ana.orgId);
  const set = await callConfirmed("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 20000, monthlyTarget: 100000 }, ana.token);
  expect(set.result.isError, JSON.stringify(set)).toBeFalsy();
}, 120_000);

const show = async (args: object, who = ana) => (await callTool("show_dashboard", args, who.token)).result;
const kpi = (metric: string) => ({ kind: "kpi", metric });
const NOVEMBER = { from: "2025-11-01", to: "2025-11-30" };

describe("show_dashboard", { timeout: 120_000 }, () => {
  it("agrees with get_sales_summary and list_orders, part by part", async () => {
    const { structuredContent: d } = await show({ ...NOVEMBER, parts: [kpi("revenue"), kpi("orders"), kpi("average_order"), { kind: "chart", by: "product", limit: 3 }, { kind: "chart", by: "customer", limit: 4 }, { kind: "table", of: "orders", limit: 5 }] });
    const summary = async (args: object) => (await callTool("get_sales_summary", args, ana.token)).result.structuredContent;
    const november = await summary({ ...NOVEMBER, groupBy: "product", limit: 3 });
    const october = await summary({ from: "2025-10-01", to: "2025-10-31", groupBy: "month" });
    const customers = await summary({ ...NOVEMBER, groupBy: "customer", limit: 4 });
    const orders = (await callTool("list_orders", { ...NOVEMBER, limit: 5 }, ana.token)).result.structuredContent;

    const [revenue, count, average, products, buyers, table] = d.parts;
    expect(november.total.orders).toBeGreaterThan(0);
    expect(revenue).toMatchObject({ value: november.total.revenue, previous: october.total.revenue });
    expect(revenue.change).toBeCloseTo((november.total.revenue - october.total.revenue) / october.total.revenue);
    expect(count.value).toBe(november.total.orders);
    expect(average.value).toBeCloseTo(november.total.revenue / november.total.orders, 1);
    expect(products).toMatchObject({ rows: november.rows, groups: november.groups });
    expect(buyers.rows).toEqual(customers.rows);
    expect(table).toMatchObject({ orders: orders.orders, matching: orders.matching });
    expect(d).toMatchObject({ currency: "PKR", period: { label: "Nov 2025", so_far: false }, compared_with: { label: "Oct 2025" }, notes: [] });
  });

  it("shows one month inside its 12-month trend", async () => {
    const { structuredContent: d } = await show({ ...NOVEMBER, parts: [{ kind: "chart", by: "month", last_12_months: true }] });
    const [chart] = d.parts;
    expect(chart.rows).toHaveLength(12);
    expect([chart.rows[0].month, chart.rows[11].month]).toEqual(["2024-12", "2025-11"]);
  });

  it("counts large orders and the target by the company's own settings, the same on the card and in the table", async () => {
    const { structuredContent: d } = await show({ from: "2025-10-01", to: "2025-12-31", parts: [kpi("large_orders"), kpi("target_progress"), kpi("revenue"), { kind: "table", of: "large_orders", limit: 20 }] });
    const [large, target, revenue, table] = d.parts;
    expect(table.matching.orders).toBe(large.value);
    expect(large.value).toBeGreaterThan(0);
    for (const order of table.orders) expect(order.total).toBeGreaterThanOrEqual(20000);
    // Three months, so three times the monthly target.
    expect(target.value).toBeCloseTo(revenue.value / 300000);
  });

  it("explains an empty period, and a company with nothing at all", async () => {
    const quiet = await show({ from: "2020-01-01", to: "2020-01-31", parts: [kpi("revenue"), { kind: "chart", by: "month" }] });
    expect(quiet.structuredContent.notes[0]).toMatch(/^No orders in this period \(2020-01-01 to 2020-01-31\)\. Your newest order is from 2025-12-/);
    expect(quiet.structuredContent.parts[0]).toMatchObject({ value: 0, change: null });
    expect(quiet.content[0].text).toContain("Your newest order is from");

    const empty = await show({ period: "last_quarter", parts: [kpi("revenue"), kpi("large_orders"), kpi("target_progress"), { kind: "table", of: "large_orders" }] }, newcomer);
    expect(empty.isError).toBeFalsy();
    const d = empty.structuredContent;
    expect(d.currency).toBeNull();
    expect(d.notes.join(" ")).toContain("no sales data yet");
    expect(d.notes.join(" ")).toContain("no settings yet");
    expect(d.parts.map((p: { value?: number | null }) => p.value)).toEqual([0, null, null, undefined]);
  });

  it.each([
    ["an unknown part", { ...NOVEMBER, parts: [{ kind: "map" }] }, "Each part must be one of"],
    ["a figure of the model's own", { ...NOVEMBER, parts: [{ kind: "kpi", metric: "revenue", value: 1 }] }, 'Unrecognized key: "value"'],
    ["a figure it doesn't have", { ...NOVEMBER, parts: [kpi("profit")] }, "average_order"],
    ["too many cards", { ...NOVEMBER, parts: ["revenue", "orders", "average_order", "large_orders", "target_progress"].map(kpi) }, "At most 4 kpi parts"],
    ["the same part twice", { ...NOVEMBER, parts: [kpi("revenue"), kpi("revenue")] }, "asked for twice"],
    ["no part", { ...NOVEMBER, parts: [] }, "at least one part"],
    ["a period and dates", { period: "last_month", ...NOVEMBER, parts: [kpi("revenue")] }, "either period, or both"],
    ["half a range", { from: "2025-11-01", parts: [kpi("revenue")] }, "either period, or both"],
    ["dates the wrong way round", { from: "2025-11-30", to: "2025-11-01", parts: [kpi("revenue")] }, "Swap them"],
    ["the future", { from: "2090-01-01", to: "2090-01-31", parts: [kpi("revenue")] }, "no forecast"],
    ["another company", { ...NOVEMBER, parts: [kpi("revenue")], org_id: "x" }, "org_id"],
  ])("refuses %s, and says what is allowed", async (_what, args, words) => {
    const res = await show(args);
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain(words);
  });
});
