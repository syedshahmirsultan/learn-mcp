import { describe, expect, it } from "vitest";
import set from "../evals/prompts.json";
import { judge, type EvalPrompt } from "../src/evals/tool-choice";
import { widgetUri } from "../src/widgets/resources";
import { rpc } from "./rpc";

const prompts = set.prompts as EvalPrompt[];
const prompt = (expect: EvalPrompt["expect"], more: Partial<EvalPrompt> = {}): EvalPrompt => ({ id: 0, who: "rep", prompt: "", widget: null, expect, ...more });
const readOnly = new Set(["list_orders", "view_draft"]);

describe("judge", () => {
  const orders = prompt({ tool: "list_orders", args: { order_no: "SO-1" } });

  it("wants the right tool with the right arguments, and ignores extra ones", () => {
    expect(judge(orders, [{ name: "list_orders", input: { order_no: "SO-1", limit: 5 } }], readOnly).pass).toBe(true);
    expect(judge(orders, [{ name: "list_orders", input: {} }], readOnly)).toEqual({ pass: false, why: "wrong order_no" });
    expect(judge(orders, [{ name: "view_draft", input: {} }], readOnly)).toEqual({ pass: false, why: "called view_draft" });
    expect(judge(orders, [], readOnly).pass).toBe(false);
  });

  it("fails an extra call that writes, even beside the right one", () => {
    const calls = [{ name: "list_orders", input: { order_no: "SO-1" } }, { name: "clear_draft", input: {} }];
    expect(judge(orders, calls, readOnly)).toEqual({ pass: false, why: "also called clear_draft, which changes data" });
  });

  it("accepts another sensible first call, but not wrong arguments for the expected tool", () => {
    const submit = prompt({ tool: "submit_draft" }, { alsoFine: ["view_draft"] });
    expect(judge(submit, [{ name: "view_draft", input: {} }], readOnly).pass).toBe(true);
  });

  it("compares lists in any order, and text by what it contains", () => {
    const p = prompt({ tool: "list_orders", args: { items: [{ product: "A", quantity: 1 }, { product: "B", quantity: 2 }], q: { contains: "15%" } } });
    const input = { items: [{ product: "B", quantity: 2 }, { product: "A", quantity: 1 }], q: "Is 15% OK?" };
    expect(judge(p, [{ name: "list_orders", input }], readOnly).pass).toBe(true);
    expect(judge(p, [{ name: "list_orders", input: { ...input, items: [{ product: "B", quantity: 1 }, { product: "A", quantity: 1 }] } }], readOnly).pass).toBe(false);
  });

  it("knows when no tool is right", () => {
    expect(judge(prompt({ tool: null }), [], readOnly).pass).toBe(true);
    expect(judge(prompt({ tool: null }), [{ name: "list_orders", input: {} }], readOnly).pass).toBe(false);
  });
});

describe("evals/prompts.json", () => {
  it("fits the tools this server really has", async () => {
    const { tools } = (await rpc(1, "tools/list", {})).result as { tools: { name: string; inputSchema: { properties?: object }; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string } } }[] };
    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(prompts.map((p) => p.id)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));

    for (const p of prompts) {
      for (const name of [p.expect.tool, p.then, ...(p.alsoFine ?? [])]) if (name) expect(byName.has(name), `prompt ${p.id}: ${name}`).toBe(true);
      const tool = p.expect.tool ? byName.get(p.expect.tool)! : undefined;
      expect(Object.keys(tool?.inputSchema.properties ?? {}), `prompt ${p.id}`).toEqual(expect.arrayContaining(Object.keys(p.expect.args ?? {})));
      expect(tool?._meta?.ui?.resourceUri ?? null, `prompt ${p.id}: widget`).toBe(p.widget && widgetUri(p.widget));
      // The connector really runs these, so they must not change anything.
      if (p.live) expect(tool?.annotations?.readOnlyHint, `prompt ${p.id}`).toBe(true);
      const changes = [p.expect.tool, p.then].some((name) => name && !byName.get(name)!.annotations?.readOnlyHint);
      expect(p.writes ?? false, `prompt ${p.id}: writes`).toBe(changes);
    }
  });
});
