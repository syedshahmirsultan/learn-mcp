import { describe, expect, it } from "vitest";
import { rpc, TASKS, testToken } from "./rpc";

// Two tools start the yearly report. Each app must see the one that fits it.

const reportTools = async (capabilities?: object) =>
  (await rpc(1, "tools/list", {}, undefined, undefined, capabilities)).result.tools.map((t: { name: string }) => t.name).filter((n: string) => /_sales_report$/.test(n));

describe("each app is shown one report tool", () => {
  it("an app that supports Tasks sees generate_sales_report", async () => {
    expect(await reportTools(TASKS)).toEqual(["generate_sales_report"]);
  });

  it("an app without Tasks sees the fallback, start_sales_report, whatever else it supports", async () => {
    expect(await reportTools({})).toEqual(["start_sales_report"]);
    const widgetsAndForms = { elicitation: {}, extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } };
    expect(await reportTools(widgetsAndForms)).toEqual(["start_sales_report"]);
  });

  it("differs in nothing else, and no shared cache may hand one app the other's list", async () => {
    const [without, withTasks] = await Promise.all([{}, TASKS].map(async (c) => (await rpc(1, "tools/list", {}, undefined, undefined, c)).result));
    const others = (r: { tools: { name: string }[] }) => r.tools.filter((t) => !/_sales_report$/.test(t.name));
    expect(others(without)).toEqual(others(withTasks));
    expect([without.cacheScope, withTasks.cacheScope]).toEqual(["private", "private"]);
  });

  it("no tool description or error hint sends the model to the tool its app can't see", async () => {
    for (const [capabilities, hidden] of [[{}, "generate_sales_report"], [TASKS, "start_sales_report"]] as const) {
      const { tools } = (await rpc(1, "tools/list", {}, undefined, undefined, capabilities)).result;
      expect(JSON.stringify(tools)).not.toContain(hidden);
    }
    const none = await rpc(1, "tools/call", { name: "get_report_status", arguments: {} }, "get_report_status", await testToken());
    expect(none.result.content[0].text).not.toMatch(/_sales_report/);
  });
});
