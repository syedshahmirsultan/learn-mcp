import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signUpTestUser, type TestUser } from "./auth";
import { callConfirmed, callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";

// The example flow in NOTES.md, step by step, with this test in the model's
// place: it knows only what the event says, and follows the
// sales-event-follow-up skill. Every argument below comes from the event.

const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };
const STAPLER = { product: "Stapler Heavy Duty", quantity: 1 };

describe("from an event to a widget or a report", { timeout: 300_000 }, () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    return () => vi.restoreAllMocks();
  });

  const poll = async (who: TestUser, name: string, cursor: string | null) => (await rpc(1, "events/poll", { name, cursor }, name, who.token)).result;
  const widgetOf = async (tool: string) =>
    (await rpc(1, "tools/list", {})).result.tools.find((t: { name: string }) => t.name === tool)._meta.ui.resourceUri;
  const order = async (who: TestUser, orderDate: string) =>
    (await callConfirmed("create_order", { customerEmail: "ayesha@khanstationers.pk", orderDate, items: [STAPLER] }, who.token)).result.structuredContent;
  const december = async (who: TestUser) =>
    (await callTool("get_sales_summary", { groupBy: "product", from: "2025-12-01", to: "2025-12-31", limit: 10 }, who.token)).result.structuredContent;

  it("sales.threshold_reached leads to the sales chart, then to the report task", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    const ana = await signUpTestUser("Flow");
    await seedDemoInto(ana.orgId);
    const before = (await december(ana)).total.revenue;
    await callConfirmed("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 50_000, monthlyTarget: before + 1 }, ana.token);

    // The client starts listening, then an order crosses the target.
    const { cursor } = await poll(ana, "sales.threshold_reached", null);
    await order(ana, "2025-12-31");
    const { events } = await poll(ana, "sales.threshold_reached", cursor);
    expect(events).toHaveLength(1);
    const { month, threshold, total } = events[0].data;
    expect({ month, threshold }).toEqual({ month: "2025-12", threshold: before + 1 });

    // The chart: the month from the event, the figures from the database.
    const [year, m] = month.split("-").map(Number);
    const lastDay = new Date(Date.UTC(year, m, 0)).toISOString().slice(0, 10);
    const chart = (await callTool("get_sales_summary", { groupBy: "product", from: `${month}-01`, to: lastDay, limit: 10 }, ana.token)).result;
    expect(chart.structuredContent.total.revenue).toBe(total);
    expect(chart.structuredContent.rows.length).toBeGreaterThan(0);
    expect(await widgetOf("get_sales_summary")).toContain("sales-chart");

    // The report: a task. The same event handled twice is still one report.
    const report = async () => (await rpc(1, "tools/call", { name: "generate_sales_report", arguments: { year } }, "generate_sales_report", ana.token, TASKS)).result;
    const [first, second] = [await report(), await report()];
    expect(first).toMatchObject({ resultType: "task", taskId: expect.any(String) });
    expect(second.taskId).toBe(first.taskId);
    const [run] = await workflow.get();
    await run.waitForStepResult({ name: "save-report" });
    const done = (await rpc(1, "tasks/get", { taskId: first.taskId }, first.taskId, ana.token, TASKS)).result;
    expect(done.status).toBe("completed");
    expect(done.result.structuredContent.report).toMatchObject({ year: 2025, orders: 120 }); // the 119 demo orders and the new one
    // It still waits for an admin: an event publishes nothing.
    expect((await callTool("get_report_status", { report_id: first.taskId }, ana.token)).result.structuredContent.status).toBe("awaiting_approval");
  });

  it("order.created leads to that one order in the orders table, in its own company only", async () => {
    const [ana, bo] = await Promise.all([signUpTestUser("Flow A"), signUpTestUser("Flow B")]);
    await Promise.all([seedDemoInto(ana.orgId), seedDemoInto(bo.orgId)]);
    const { cursor } = await poll(ana, "order.created", null);
    // On a day that already has orders or not, the table shows just this one.
    const saved = await order(ana, "2025-12-31");
    await order(ana, "2025-12-31");
    const [event] = (await poll(ana, "order.created", cursor)).events;
    expect(event.data.order_no).toBe(saved.order_no);

    const { result } = await callTool("list_orders", { order_no: event.data.order_no }, ana.token);
    expect(result.structuredContent.matching.orders).toBe(1);
    expect(result.structuredContent.orders[0]).toMatchObject({ order_no: saved.order_no, products: STAPLER.product, total: event.data.total });
    expect(await widgetOf("list_orders")).toContain("orders-table");
    // Another company's order number finds nothing.
    expect((await callTool("list_orders", { order_no: event.data.order_no }, bo.token)).result.structuredContent.orders).toEqual([]);
  });

  it("the server offers the follow-up skill to every signed-in user", async () => {
    const { skills } = (await rpc(1, "skills/list", {})).result;
    const skill = skills.find((s: { frontmatter: { name: string } }) => s.frontmatter.name === "sales-event-follow-up");
    expect(skill.frontmatter.description).toMatch(/order\.created.*sales\.threshold_reached/);
  });
});
