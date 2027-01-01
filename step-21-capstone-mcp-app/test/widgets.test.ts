import { describe, expect, it } from "vitest";
import { PART_CHOICE, WIDGETS as LIBRARY, widgetDescription } from "../src/widgets/library";
import { widgetHtml, widgetUri } from "../src/widgets/resources";
import { callTool, everyTool, rpc } from "./rpc";

// Every widget folder (widgets/<name>/index.html), found at build time the
// same way the server finds the built files.
const sources = import.meta.glob("../widgets/*/index.html", { query: "?raw", import: "default", eager: true });
const names = Object.keys(sources).map((path) => path.split("/").at(-2)!);

describe("widget build", () => {
  it("builds every widget folder into one self-contained HTML file the Worker bundles", () => {
    for (const name of names) {
      const html = widgetHtml(name);
      expect(html, `dist/widgets/${name}.html (run npm run build:widgets)`).toBeDefined();
      // Inlined, not linked: the host's iframe blocks scripts and styles
      // from other origins, so an external src or stylesheet renders blank.
      expect(html).not.toMatch(/<script[^>]+\bsrc=/i);
      expect(html).not.toMatch(/<link[^>]+rel=["']?stylesheet/i);
      expect(html).toContain("<script");
    }
  });

  it("gives each widget an address of its own, with a fingerprint of its HTML", () => {
    // Apps keep a copy by address, so the address must change when the HTML does.
    for (const name of names) expect(widgetUri(name)).toMatch(new RegExp(`^ui://stockroom/${name}\\.[0-9a-f]{8}\\.html$`));
    expect(new Set(names.map((name) => widgetUri(name).split(".").at(-2))).size).toBe(names.length);
  });
});

// The widgets each tool shows, over the real /mcp endpoint, as a host sees them.
const WIDGETS = [
  { tool: "list_orders", name: "orders-table" },
  { tool: "get_sales_summary", name: "sales-chart" },
  { tool: "show_dashboard", name: "dashboard" },
  { tool: "answer_business_question", name: "answer-table" },
  { tool: "view_draft", name: "draft-summary" },
  { tool: "get_import_status", name: "import-status" },
  { tool: "open_order_form", name: "order-form" },
  { tool: "generate_sales_report", name: "task-status" },
  { tool: "start_sales_report", name: "task-status" },
  { tool: "get_report_status", name: "task-status" },
  { tool: "get_my_plan", name: "plan-usage" },
];

describe("tools link to their widgets (MCP Apps)", () => {
  it("each widget tool points at its ui:// resource with the standard _meta.ui.resourceUri", async () => {
    const result = await everyTool();
    for (const { tool, name } of WIDGETS) {
      const listed = result.tools.find((t: { name: string }) => t.name === tool);
      expect(listed, tool).toBeDefined();
      expect(listed._meta?.ui?.resourceUri).toBe(widgetUri(name));
      // Standard keys only: nothing ChatGPT-only (openai/*) on the tool.
      expect(Object.keys(listed._meta).filter((k) => k.startsWith("openai/"))).toEqual([]);
    }
  });

  it("serves each widget as text/html;profile=mcp-app, so hosts render it instead of showing its source", async () => {
    for (const { name } of WIDGETS) {
      const uri = widgetUri(name);
      const read = await rpc(2, "resources/read", { uri }, uri);
      const [content] = read.result.contents;
      expect(content.mimeType).toBe("text/html;profile=mcp-app");
      expect(content.text).toBe(widgetHtml(name));
    }
  });

  it("answers an earlier address with today's widget, and an unknown one with an error", async () => {
    for (const uri of ["ui://stockroom/order-form.html", "ui://stockroom/order-form.00000000.html"]) {
      const read = await rpc(3, "resources/read", { uri }, uri);
      expect(read.result.contents[0], uri).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app", text: widgetHtml("order-form") });
    }
    const unknown = "ui://stockroom/nothing.html";
    expect((await rpc(4, "resources/read", { uri: unknown }, unknown)).result).toBeUndefined();
  });
});

describe("the widget library's descriptions", () => {
  it("cover every built widget, and reach the model with the part to choose", async () => {
    expect(Object.keys(LIBRARY).sort()).toEqual([...names].sort());
    const { resources } = (await rpc(5, "resources/list", {})).result;
    for (const [name, widget] of Object.entries(LIBRARY)) {
      const listed = resources.find((r: { uri: string }) => r.uri === widgetUri(name));
      expect(listed?.description, name).toBe(widgetDescription(widget));
    }
  });

  it("each result part names what to use instead, so no two claim the same question", () => {
    const { form, ...results } = PART_CHOICE;
    for (const [kind, line] of Object.entries(results)) expect(line, kind).toMatch(/[Uu]se a|a table\.|a chart\./);
    expect(form).toContain("Never for showing results");
  });
});

describe("OrdersTable payload", () => {
  it("a full page of list_orders stays far below a host's tool-result limit", async () => {
    const res = await callTool("list_orders", { limit: 50 });
    expect(res.result.isError).toBeFalsy();
    // The build-mcp-app skill budgets ~130 KB per result (hosts cap ~150k characters).
    expect(JSON.stringify(res.result).length).toBeLessThan(130_000);
    expect(res.result.structuredContent).toMatchObject({ orders: expect.any(Array), matching: expect.any(Object) });
  });
});

describe("the model can tell the widgets apart", () => {
  // Each widget tool says when to pick it and points to the others, so
  // "show me orders", "chart my sales" and "enter an order" each land on one.
  const routes: Record<string, string[]> = {
    list_orders: ["SEE INDIVIDUAL ORDERS", "get_sales_summary", "open_order_form"],
    get_sales_summary: ["AS A CHART", "show_dashboard", "list_orders", "open_order_form"],
    show_dashboard: ["ON ONE SCREEN", "get_sales_summary", "list_orders", "last quarter"],
    open_order_form: ["ENTER A NEW ORDER", "create_order", "list_orders", "get_sales_summary"],
    create_order: ["open_order_form"],
    answer_business_question: ["get_sales_summary", "show_dashboard", "list_orders"],
    view_draft: ["submit_draft", "list_orders"],
  };
  it("each description names when to use it and the alternatives", async () => {
    const result = await everyTool();
    for (const [tool, mentions] of Object.entries(routes)) {
      const description: string = result.tools.find((t: { name: string }) => t.name === tool).description;
      for (const m of mentions) expect(description, `${tool} mentions ${m}`).toContain(m);
    }
  });
});
