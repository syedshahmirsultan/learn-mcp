import { describe, expect, it } from "vitest";
import { CHANGES_DATA, intoNotes, possibleScreens, resultsTables, SCREEN_OF, score, type Seen } from "../src/evals/app-run";
import { judge, type EvalPrompt } from "../src/evals/tool-choice";
import { WIDGETS } from "../src/widgets/library";
import set from "../evals/prompts.json";
import { everyTool } from "./rpc";

const prompts = set.prompts as EvalPrompt[];
const prompt = (more: Partial<EvalPrompt>): EvalPrompt => ({ id: 1, who: "staff", prompt: "x | y", widget: null, expect: { tool: null }, ...more });
const seen = (more: Partial<Seen>): Seen => ({ tools: [], screens: [], right: true, note: "", on: "2027-01-01", ...more });

describe("the 25 prompts", () => {
  it("name only tools, arguments and screens that the server really has", async () => {
    const { tools } = await everyTool();
    const byName = new Map(tools.map((t) => [t.name as string, t]));
    expect(prompts.map((p) => p.id)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    for (const p of prompts) {
      const fine = [p.expect.tool, p.then, ...(p.alsoFine ?? [])].filter((t) => t != null);
      for (const name of fine) expect(byName.has(name), `prompt ${p.id}: ${name}`).toBe(true);
      const properties = p.expect.tool ? byName.get(p.expect.tool)!.inputSchema.properties : {};
      for (const arg of Object.keys(p.expect.args ?? {})) expect(properties, `prompt ${p.id}`).toHaveProperty(arg);
      for (const screen of [p.widget, ...(p.alsoWidgets ?? [])]) if (screen) expect(WIDGETS, `prompt ${p.id}`).toHaveProperty(screen);
      // A screen that no expected tool opens could never appear.
      if (p.widget) expect(possibleScreens(fine), `prompt ${p.id}`).toContain(p.widget);
      expect(p.writes ?? false, `prompt ${p.id}: writes`).toBe([p.expect.tool, p.then].some((t) => t != null && CHANGES_DATA.has(t)));
      if (p.live) expect(byName.get(p.expect.tool!)!.annotations.readOnlyHint, `prompt ${p.id}`).toBe(true);
      expect(p.right, `prompt ${p.id}`).toBeTruthy();
    }
  });

  it("cover both people and every screen", () => {
    expect(new Set(prompts.map((p) => p.who))).toEqual(new Set(["staff", "manager"]));
    expect(new Set(prompts.map((p) => p.widget).filter(Boolean))).toEqual(new Set(Object.keys(WIDGETS)));
  });

  it("the lists used for scoring fit the server", async () => {
    const { tools } = await everyTool();
    expect(new Set(tools.filter((t) => !t.annotations.readOnlyHint).map((t) => t.name))).toEqual(CHANGES_DATA);
    const opens = Object.fromEntries(tools.flatMap((t) => (t._meta?.ui?.resourceUri ? [[t.name, /([a-z-]+?)(?:\.[0-9a-f]+)?\.html$/.exec(t._meta.ui.resourceUri)?.[1]]] : [])));
    expect(Object.keys(opens).sort()).toEqual(Object.keys(SCREEN_OF).sort());
  });
});

describe("scoring what a person saw", () => {
  const stock = prompt({ expect: { tool: "show_stock" }, widget: "stock-table" });

  it("wants the tool, the screen and the answer", () => {
    expect(score(stock, seen({ tools: ["show_stock"], screens: ["stock-table"] })).pass).toBe(true);
    expect(score(stock, seen({ tools: ["show_stock"] })).why).toBe("showed no screen");
    expect(score(stock, seen({ tools: ["show_stock"], screens: ["stock-table"], right: false })).why).toBe("the answer wasn't right");
    expect(score(stock, seen({ screens: [] })).why).toContain("called no tool");
    expect(score(stock, seen({ tools: ["show_stock", "show_dashboard"], screens: ["stock-table", "dashboard"] })).screen).toBe(false);
  });

  it("fails a change that nobody asked for, even beside the right tool", () => {
    expect(score(stock, seen({ tools: ["show_stock", "record_stock_counts"], screens: ["stock-table"] })).why).toBe("also called record_stock_counts, which changes data");
  });

  it("looking it up isn't doing it", () => {
    const count = prompt({ expect: { tool: "show_stock" }, then: "record_stock_counts", alsoFine: ["record_stock_counts"], alsoWidgets: ["stock-table"] });
    expect(score(count, seen({ tools: ["show_stock"], screens: ["stock-table"] })).why).toBe("never called record_stock_counts");
    expect(score(count, seen({ tools: ["show_stock", "record_stock_counts"] })).pass).toBe(true);
  });

  it("allows an answer without a tool where that is right, here and in the automatic run", () => {
    const none = prompt({ orNone: true, alsoFine: ["show_stock"], alsoWidgets: ["stock-table"] });
    expect(score(none, seen({})).pass).toBe(true);
    expect(score(none, seen({ tools: ["show_stock"], screens: ["stock-table"] })).pass).toBe(true);
    expect(judge(none, [{ name: "show_stock", input: {} }], new Set(["show_stock"])).pass).toBe(true);
    expect(judge(none, [{ name: "save_products", input: {} }], new Set(["show_stock"])).pass).toBe(false);
  });
});

describe("the tables in NOTES.md", () => {
  it("leave what wasn't run empty, and change nothing outside the markers", () => {
    const tables = resultsTables([prompt({}), prompt({ id: 2 })], { chatgpt: { 1: seen({ right: false, note: "a | b" }) } });
    expect(tables).toContain("| ChatGPT | 1 of 2 | 1 of 1 | 1 of 1 | 0 of 1 | 0 of 1 |");
    expect(tables).toContain("| claude.ai | 0 of 2 |  |  |  |  |");
    expect(tables).toContain("**fail**: the answer wasn't right. a \\| b |");
    const notes = "before\n<!-- eval:start -->\nold\n<!-- eval:end -->\nafter\n";
    expect(intoNotes(notes, "new")).toBe("before\n<!-- eval:start -->\nnew\n<!-- eval:end -->\nafter\n");
    expect(() => intoNotes("nothing", "new")).toThrow("eval:start");
  });
});
