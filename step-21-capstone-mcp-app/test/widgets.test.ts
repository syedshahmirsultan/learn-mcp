import { describe, expect, it } from "vitest";
import { PART_CHOICE, WIDGETS as LIBRARY, widgetDescription } from "../src/widgets/library";
import { widgetHtml, widgetUri } from "../src/widgets/resources";
import { everyTool, rpc } from "./rpc";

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
  { tool: "get_my_plan", name: "plan-usage" },
  { tool: "show_stock", name: "stock-table" },
  { tool: "open_reorder_form", name: "reorder-form" },
  { tool: "show_dashboard", name: "dashboard" },
  ...["show_purchase_order", "save_draft_order", "receive_delivery", "place_purchase_order", "cancel_purchase_order"].map((tool) => ({ tool, name: "order-card" })),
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
    for (const uri of ["ui://stockroom/plan-usage.html", "ui://stockroom/plan-usage.00000000.html"]) {
      const read = await rpc(3, "resources/read", { uri }, uri);
      expect(read.result.contents[0], uri).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app", text: widgetHtml("plan-usage") });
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

  it("say which tools each widget comes with, and those tools really show it", () => {
    for (const [name, { shows }] of Object.entries(LIBRARY)) {
      for (const { tool } of WIDGETS.filter((w) => w.name === name)) expect(shows, name).toContain(tool);
    }
  });

  it("each tool with a screen sends the model to the right neighbour for the other questions", async () => {
    const { tools } = await everyTool();
    const text = (name: string) => tools.find((t: { name: string }) => t.name === name).description as string;
    const neighbours: Record<string, string[]> = {
      show_stock: ["open_reorder_form", "show_dashboard", "list_stock_movements"],
      open_reorder_form: ["show_stock", "save_draft_order"],
      show_dashboard: ["show_stock", "open_reorder_form", "list_purchase_orders"],
      show_purchase_order: ["list_purchase_orders"],
      save_draft_order: ["open_reorder_form"],
    };
    for (const [name, others] of Object.entries(neighbours)) for (const other of others) expect(text(name), name).toContain(other);
  });

  it("each result part names what to use instead, so no two claim the same question", () => {
    const { form, ...results } = PART_CHOICE;
    for (const [kind, line] of Object.entries(results)) expect(line, kind).toMatch(/[Uu]se a|a table\.|a chart\./);
    expect(form).toContain("Never for showing results");
  });
});
