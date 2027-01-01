import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "../rpc";
import { withOwnerDb } from "../owner-db";
import { companies, expectNoneOf } from "./companies";

// Setting up the two companies (sales data, policies, vectors, in two
// databases) takes a while on a slow machine: do it once, before any test.
beforeAll(async () => {
  await companies();
}, 600_000);

// Guessed order IDs and cursors, guessed resource and note URIs, and prompts.

const cursorFor = (id: number, d: string, f: string, v = 2) =>
  btoa(JSON.stringify({ v, d, id, f })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("guessed order IDs", () => {
  it("B's real cursor is refused when A uses it", async () => {
    const { a, b } = await companies();
    const page = await callTool("list_orders", { limit: 5 }, b.admin.token);
    const cursor = page.result.structuredContent.nextCursor as string;
    expect(cursor).toBeTruthy();
    const res = await callTool("list_orders", { limit: 5, cursor }, a.admin.token);
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/another company/);
  });

  it("hand-made cursors pointing at B's real order ids are refused or show only A's orders", async () => {
    const { a, b } = await companies();
    for (const o of b.orders.slice(-1)) {
      for (const f of ["0", "guess"]) {
        for (const v of [1, 2]) {
          const res = await callTool("list_orders", { limit: 50, cursor: cursorFor(o.id, o.date, f, v) }, a.admin.token);
          expectNoneOf(b, res, `cursor ${o.id}`);
          expect(res.result.isError).toBe(true);
        }
      }
    }
  });

  it("searching for B's order number, customer or product finds nothing", async () => {
    const { a, b } = await companies();
    for (const args of [{ customer: b.orderNo }, { customer: b.customerEmail }, { product: b.product }]) {
      const res = await callTool("list_orders", args, a.admin.token);
      expect(res.result.structuredContent.orders, JSON.stringify(args)).toEqual([]);
      expectNoneOf(b, res, JSON.stringify(args));
    }
  });
});

describe("resources", () => {
  it("lists the same resources for both companies, with no company in any URI", async () => {
    const { a, b } = await companies();
    const listA = (await rpc(1, "resources/list", {}, undefined, a.admin.token)).result.resources;
    const listB = (await rpc(1, "resources/list", {}, undefined, b.admin.token)).result.resources;
    expect(listA.map((r: { uri: string }) => r.uri)).toEqual(listB.map((r: { uri: string }) => r.uri));
    expectNoneOf(b, listA, "resources/list");
    const templates = (await rpc(1, "resources/templates/list", {}, undefined, a.admin.token)).result?.resourceTemplates ?? [];
    // Only two templates, and neither takes a company. Earlier widget addresses
    // answer with today's widget, which holds no company data (test/widgets.test.ts).
    // Skills: each read is checked against the CALLER's own skill manifests
    // (src/skills), and test/skills.test.ts reads outside them and is refused.
    expect(templates.map((t: { uriTemplate: string }) => t.uriTemplate).sort()).toEqual(["skill://{+path}", "ui://stockroom/{file}"]);
    expectNoneOf(b, templates, "resources/templates/list");
  });

  it("the schema resource shows A's own row counts, never B's", async () => {
    const { a, b } = await companies();
    const res = await rpc(1, "resources/read", { uri: "sales://schema" }, "sales://schema", a.admin.token);
    expectNoneOf(b, res, "sales://schema");
    const aOrders = await withOwnerDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [a.admin.orgId])).rows[0].n);
    expect(res.result.contents[0].text).toMatch(new RegExp(`\\borders\\b[^\\n]*\\b${aOrders}\\b`));
  });

  it("guessed URIs naming B (schema variants, notes, settings, orders) are not found", async () => {
    const { a, b } = await companies();
    const org = b.admin.orgId;
    const guesses = [
      `sales://schema?org=${org}`,
      `sales://schema/${org}`,
      `sales://${org}/schema`,
      `sales://orders/${b.orders[0].id}`,
      `ui://stockroom/${org}.html`,
      `notes://${b.admin.userId}/1`,
      `note://${org}/${b.admin.userId}/1`,
      `notes://org:${org}:user:${b.admin.userId}`,
      `kv://org:${org}:settings`,
      `stockroom://companies/${org}/settings`,
    ];
    for (const uri of guesses) {
      const res = await rpc(1, "resources/read", { uri }, uri, a.admin.token);
      expect(res.error ?? res.result?.isError, uri).toBeTruthy();
      expectNoneOf(b, res, uri, uri);
    }
  });
});

describe("prompts", () => {
  it("review_sales builds the same text for both companies, and ignores a company argument", async () => {
    const { a, b } = await companies();
    const listA = (await rpc(1, "prompts/list", {}, undefined, a.admin.token)).result.prompts;
    expect(listA.map((p: { name: string }) => p.name)).toEqual(["review_sales"]);
    const get = (token: string, args: object) => rpc(1, "prompts/get", { name: "review_sales", arguments: args }, "review_sales", token);
    const asA = await get(a.admin.token, { year: "2025" });
    const asB = await get(b.admin.token, { year: "2025" });
    expect(asA.result.messages).toEqual(asB.result.messages); // no company data in the prompt itself
    const smuggled = await get(a.admin.token, { year: "2025", org_id: b.admin.orgId });
    expectNoneOf(b, smuggled, "prompts/get with org_id");
    const unknown = await rpc(1, "prompts/get", { name: `review_${b.admin.orgId}`, arguments: {} }, undefined, a.admin.token);
    expect(unknown.error).toBeTruthy();
  });
});
