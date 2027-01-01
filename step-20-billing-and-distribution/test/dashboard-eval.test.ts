import { describe, expect, it } from "vitest";
import set from "../evals/dashboard-prompts.json";
import { possibleWidgets, resultsPage, score, WIDGET_OF, type DashboardPrompt, type Seen } from "../src/evals/dashboard-eval";
import { widgetUri } from "../src/widgets/resources";
import { rpc } from "./rpc";

const prompts = set.prompts as DashboardPrompt[];
const changes = new Set(set.changesData);
const seen = (tools: string[], widgets: string[], right = true): Seen => ({ tools, widgets, checked: true, right, note: "", on: "2026-12-31" });
const p = (id: number) => prompts.find((x) => x.id === id)!;
const passes = (id: number, s: Seen) => score(p(id), s, changes).pass;

describe("scoring what a person saw", () => {
  it("needs the tool, the widget and the answer", () => {
    expect(score(p(1), seen(["show_dashboard"], ["dashboard"]), changes)).toEqual({ tool: true, widget: true, right: true, pass: true, why: "" });
    expect(score(p(1), seen(["get_sales_summary"], ["sales-chart"], false), changes)).toEqual({ tool: false, widget: false, right: false, pass: false, why: "called get_sales_summary; showed sales-chart; the answer wasn't right" });
    expect(passes(1, seen(["show_dashboard"], []))).toBe(false);
    expect(passes(1, seen([], []))).toBe(false);
  });

  it("doesn't pass a prompt for reading the settings, or for an extra widget alone", () => {
    expect(passes(3, seen(["get_company_settings", "get_sales_summary"], ["dashboard"]))).toBe(false);
    expect(passes(2, seen(["show_dashboard", "list_orders"], ["dashboard", "orders-table"]))).toBe(true);
    expect(passes(2, seen(["show_dashboard", "list_orders"], ["orders-table"]))).toBe(false);
  });

  it("fails a call that changes data, and an extra wrong widget", () => {
    expect(score(p(8), seen(["open_order_form", "create_order"], ["order-form"]), changes).why).toBe("also called create_order, which changes data");
    expect(passes(18, seen(["show_dashboard", "get_sales_summary"], ["dashboard", "sales-chart"]))).toBe(false);
  });

  it("lets a question that no tool can answer be answered in words, or beside our own sales", () => {
    for (const id of [12, 14, 20]) {
      expect(passes(id, seen([], []))).toBe(true);
      expect(passes(id, seen(["show_dashboard"], ["dashboard"]))).toBe(true);
      expect(passes(id, seen([], [], false))).toBe(false);
      expect(passes(id, seen(["start_sales_report"], []))).toBe(false);
    }
  });

  it("counts a widget only once somebody has checked it", () => {
    const unsure = { ...seen(["show_dashboard"], []), checked: false };
    expect(score(p(1), unsure, changes)).toMatchObject({ tool: true, widget: null, pass: null });
    expect(score(p(1), { ...unsure, right: false }, changes).pass).toBe(false);
    expect(possibleWidgets(["whoami", "show_dashboard", "show_dashboard"])).toEqual(["dashboard"]);
  });

  it("writes a page that doesn't count prompts nobody ran", () => {
    const page = resultsPage(prompts, { claude: { 1: seen(["show_dashboard"], ["dashboard"]) } }, changes);
    expect(page).toContain("| Claude | 1 of 20 | 1 of 1 | 1 of 1 | 1 of 1 | 1 of 1 |");
    expect(page).toContain("| ChatGPT | 0 of 20 |  |  |  |  |");
  });
});

it("evals/dashboard-prompts.json fits the tools and widgets this server really has", async () => {
  const { tools } = (await rpc(1, "tools/list", {})).result as { tools: { name: string; inputSchema: { properties?: object }; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } }[] };
  const byName = new Map(tools.map((t) => [t.name, t]));
  expect(prompts.map((x) => x.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  // generate_sales_report is only listed for apps with MCP Tasks.
  const writing = tools.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name);
  expect([...changes]).toEqual(expect.arrayContaining(writing));
  for (const t of tools) expect(t._meta?.ui?.resourceUri ?? null, t.name).toBe(WIDGET_OF[t.name] ? widgetUri(WIDGET_OF[t.name]) : null);
  for (const x of prompts) {
    for (const name of [x.expect.tool, ...(x.alsoFine ?? [])]) if (name && name !== "generate_sales_report") expect(byName.has(name), `prompt ${x.id}: ${name}`).toBe(true);
    const tool = x.expect.tool ? byName.get(x.expect.tool)! : undefined;
    expect(Object.keys(tool?.inputSchema.properties ?? {}), `prompt ${x.id}`).toEqual(expect.arrayContaining(Object.keys(x.expect.args ?? {})));
    expect(tool?._meta?.ui?.resourceUri ?? null, `prompt ${x.id}: widget`).toBe(x.widget && widgetUri(x.widget));
  }
});
