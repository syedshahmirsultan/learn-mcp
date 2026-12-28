import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool, request } from "./rpc";
import { B_EMAIL, MARKER, twoCompanies } from "./two-companies";

// Negative tests for the tenant context: membership decides which company's
// data a call may touch, the role decides what it may do there, and nothing
// the model sends can change either.

/** Adds `user` to `admin`'s company with `role`, and returns a token for that company. */
async function join(user: TestUser, admin: TestUser, role: "admin" | "member"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), admin.orgId, user.userId, role, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
}

describe("a removed member's token", () => {
  it("works before the removal and is refused with 403 on the very next call after it", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "member");

    const before = await callTool("whoami", {}, bo.token);
    expect(before.result.structuredContent.orgId).toBe(ana.orgId);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(bo.userId, ana.orgId).run();

    // Same token, still unexpired: refused for tool calls and for listing alike.
    for (const [method, params] of [
      ["tools/call", { name: "answer_business_question", arguments: { question: "average_order_value" } }],
      ["tools/list", {}],
      ["resources/read", { uri: "sales://schema" }],
    ] as const) {
      const res = await request(1, method, params, "name" in params ? params.name : undefined, bo.token);
      expect(res.status, method).toBe(403);
    }
  });

  it("doesn't touch the user's other company", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo"); // Bo's own company
    const boInAna = await join(bo, ana, "member");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(bo.userId, ana.orgId).run();

    expect((await request(1, "tools/list", {}, undefined, boInAna.token)).status).toBe(403);
    const own = await callTool("whoami", {}, bo.token);
    expect(own.result.structuredContent).toMatchObject({ orgId: bo.orgId, role: "admin" });
  });
});

describe("a demoted admin", () => {
  it("is refused an admin tool on the next call, with the same token", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "admin");

    const asAdmin = await callTool("list_company_members", {}, bo.token);
    expect(asAdmin.result.isError).toBeFalsy();
    expect(asAdmin.result.structuredContent.members).toHaveLength(2);

    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2")
      .bind(bo.userId, ana.orgId)
      .run();

    const demoted = await callTool("list_company_members", {}, bo.token);
    expect(demoted.result.isError).toBe(true);
    expect(demoted.result.content[0].text).toMatch(/^403 Forbidden/);
    expect(demoted.result.structuredContent).toBeUndefined();
  });

  it("still reads the company's data as a member (role limits actions, not membership)", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "admin");
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1").bind(bo.userId).run();
    const res = await callTool("answer_business_question", { question: "average_order_value" }, bo.token);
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
      ["list_orders", { limit: 50 }],
      ["list_orders", { customer: B_EMAIL }],
      ["get_sales_summary", { groupBy: "customer", limit: 50 }],
      ["answer_business_question", { question: "inactive_customers" }],
      ["answer_business_question", { question: "slow_products" }],
      ["describe_schema", { table: "orders" }],
      ["compare_designs", { question: "customer_count" }],
      ["list_company_members", {}],
    ];
    for (const [name, args] of calls) {
      const withB = await callTool(name, { ...args, ...smuggled }, a.token);
      const text = JSON.stringify(withB.result);
      expect(text, name).not.toContain(MARKER);
      expect(text, name).not.toContain(B_EMAIL);
      expect(text, name).not.toContain(b.orgId);
      expect(text, name).not.toContain(b.userId);
      // From step 16 an argument the tool doesn't know is refused (z.strictObject), not ignored.
      expect(withB.result.isError, name).toBe(true);
      expect(withB.result.structuredContent, name).toBeUndefined();
      expect(text, name).toContain("org_id");
    }
    const who = await callTool("whoami", {}, a.token);
    expect(who.result.structuredContent).toMatchObject({ orgId: a.orgId, userId: a.userId });
  }, 120_000 /* seeds two companies, then 10 tool calls */);

  it("a token for a company the user isn't in is refused, even if it is correctly signed", async () => {
    const { a, b } = await twoCompanies();
    const forged = await accessTokenFor(a.userId, b.orgId);
    expect((await request(1, "tools/list", {}, undefined, forged)).status).toBe(403);
  });
});
