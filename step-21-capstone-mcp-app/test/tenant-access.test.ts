import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool, request } from "./rpc";
import { MARKER, SETTINGS, twoCompanies } from "./two-companies";

// Negative tests for the tenant context: membership decides which company's
// data a call may touch, the role decides what it may do there, and nothing
// the model sends can change either.

/** Adds `user` to `manager`'s company with `role`, and returns a token for that company. */
async function join(user: TestUser, manager: TestUser, role: "manager" | "staff"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), manager.orgId, user.userId, role, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: manager.orgId, token: await accessTokenFor(user.userId, manager.orgId) };
}

describe("a removed member's token", () => {
  it("works before the removal and is refused with 403 on the very next call after it", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "staff");

    const before = await callTool("whoami", {}, bo.token);
    expect(before.result.structuredContent.orgId).toBe(ana.orgId);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(bo.userId, ana.orgId).run();

    // Same token, still unexpired: refused for tool calls and for listing alike.
    for (const [method, params] of [
      ["tools/call", { name: "get_company_settings", arguments: {} }],
      ["tools/list", {}],
      ["resources/list", {}],
    ] as const) {
      const res = await request(1, method, params, "name" in params ? params.name : undefined, bo.token);
      expect(res.status, method).toBe(403);
    }
  });

  it("doesn't touch the user's other company", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo"); // Bo's own company
    const boInAna = await join(bo, ana, "staff");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(bo.userId, ana.orgId).run();

    expect((await request(1, "tools/list", {}, undefined, boInAna.token)).status).toBe(403);
    const own = await callTool("whoami", {}, bo.token);
    expect(own.result.structuredContent).toMatchObject({ orgId: bo.orgId, role: "manager" });
  });
});

describe("a demoted manager", () => {
  it("is refused a manager's tool on the next call, with the same token", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "manager");

    const asManager = await callTool("list_company_members", {}, bo.token);
    expect(asManager.result.isError).toBeFalsy();
    expect(asManager.result.structuredContent.members).toHaveLength(2);

    await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ?1 AND organizationId = ?2")
      .bind(bo.userId, ana.orgId)
      .run();

    const demoted = await callTool("list_company_members", {}, bo.token);
    expect(demoted.result.isError).toBe(true);
    expect(demoted.result.content[0].text).toMatch(/^403 Forbidden/);
    expect(demoted.result.structuredContent).toBeUndefined();
  });

  it("still reads the company's data as staff (role limits actions, not membership)", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "manager");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ?1").bind(bo.userId).run();
    const res = await callTool("get_company_settings", {}, bo.token);
    expect(res.result.isError).toBeFalsy();
  });
});

describe("a tool argument that names another company", () => {
  it("no tool's input schema has a company, user or tenant field", async () => {
    const list = { result: await everyTool() };
    const banned = /^(org|organization|company|tenant|user|member)(_?id)?$/i;
    for (const tool of list.result.tools as { name: string; inputSchema: { properties?: object } }[]) {
      const fields = Object.keys(tool.inputSchema.properties ?? {});
      expect(fields.filter((f) => banned.test(f) || /(^|_)(org|user|tenant)_?id$/i.test(f)), tool.name).toEqual([]);
    }
  });

  it("is refused: company A calling with company B's IDs gets an error, and nothing of B's", async () => {
    const { a, b } = await twoCompanies();
    const smuggled = { org_id: b.orgId, orgId: b.orgId, organizationId: b.orgId, tenant_id: b.orgId, user_id: b.userId };
    const calls: [string, object][] = [
      ["whoami", {}],
      ["get_company_settings", {}],
      ["get_my_plan", {}],
      ["list_company_members", {}],
      ["update_company_settings", { currency: "USD" }],
      ["invite_member", { email: "x@example.com" }],
      ["upgrade_plan", { plan: "pro" }],
      ["show_stock", {}],
      ["show_purchase_order", { order_number: "PO-1001" }],
      ["record_stock_movement", { product_id: 1, kind: "issued", quantity: 1 }],
      ["save_supplier", { name: "New supplier" }],
    ];
    for (const [name, args] of calls) {
      const withB = await callTool(name, { ...args, ...smuggled }, a.token);
      const text = JSON.stringify(withB.result);
      expect(text, name).not.toContain(MARKER);
      expect(text, name).not.toContain(SETTINGS.b.timeZone);
      expect(text, name).not.toContain(b.orgId);
      expect(text, name).not.toContain(b.userId);
      // An argument the tool doesn't know is refused (z.strictObject), not ignored.
      expect(withB.result.isError, name).toBe(true);
      expect(withB.result.structuredContent, name).toBeUndefined();
      expect(text, name).toContain("org_id");
    }
    const who = await callTool("whoami", {}, a.token);
    expect(who.result.structuredContent).toMatchObject({ orgId: a.orgId, userId: a.userId });
  });

  it("a token for a company the user isn't in is refused, even if it is correctly signed", async () => {
    const { a, b } = await twoCompanies();
    const forged = await accessTokenFor(a.userId, b.orgId);
    expect((await request(1, "tools/list", {}, undefined, forged)).status).toBe(403);
  });
});
