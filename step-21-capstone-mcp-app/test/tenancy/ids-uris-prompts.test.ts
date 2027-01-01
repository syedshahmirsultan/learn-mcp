import { beforeAll, describe, expect, it } from "vitest";
import { rpc } from "../rpc";
import { companies, expectNoneOf } from "./companies";

beforeAll(async () => void (await companies()), 600_000);

// Guessed addresses. Guessed IDs of products, suppliers and orders are in
// inventory.test.ts.

describe("resources", () => {
  it("lists the same resources for both companies, with no company in any URI", async () => {
    const { a, b } = await companies();
    const listA = (await rpc(1, "resources/list", {}, undefined, a.manager.token)).result.resources;
    const listB = (await rpc(1, "resources/list", {}, undefined, b.manager.token)).result.resources;
    expect(listA.length).toBeGreaterThan(0);
    expect(listA).toEqual(listB);
    const templates = (await rpc(1, "resources/templates/list", {}, undefined, a.manager.token)).result.resourceTemplates;
    // Skills: only the files in src/skills exist, the same for everyone.
    // Earlier widget addresses answer with today's widget, which holds no
    // company data (test/widgets.test.ts). It takes no company.
    expect(templates.map((t: { uriTemplate: string }) => t.uriTemplate)).toEqual(["ui://stockroom/{file}", "skill://{+path}"]);
  });

  it("guessed URIs naming B (settings, stock, widgets) are not found", async () => {
    const { a, b } = await companies();
    const org = b.manager.orgId;
    for (const uri of [
      `ui://stockroom/${org}.html`,
      `ui://stockroom/plan-usage.html?org=${org}`,
      `inventory://${org}/stock`,
      `skill://stockroom/${org}/weekly-reorder-review/SKILL.md`,
      `skill://stockroom/weekly-reorder-review/SKILL.md?org_id=${org}`,
      `stockroom://companies/${org}/settings`,
      `kv://org:${org}:settings`,
      `org:${org}:user:${b.manager.userId}`,
    ]) {
      const res = await rpc(1, "resources/read", { uri }, uri, a.manager.token);
      expect(res.error ?? res.result?.isError, uri).toBeTruthy();
      expectNoneOf(b, res, uri, uri);
    }
  });
});

describe("prompts", () => {
  it("the server has none, and a guessed one is refused", async () => {
    const { a, b } = await companies();
    expect((await rpc(1, "prompts/list", {}, undefined, a.manager.token)).result?.prompts ?? []).toEqual([]);
    const name = `review_${b.manager.orgId}`;
    expect((await rpc(1, "prompts/get", { name, arguments: {} }, name, a.manager.token)).error).toBeTruthy();
  });
});
