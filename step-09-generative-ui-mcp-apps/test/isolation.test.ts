import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// Sales data belongs to a company: everyone in the company sees it, nobody
// outside it does. Only admins can list a company's members.

/** Adds `user` to `admin`'s company as a plain member, and returns a token for that company. */
async function joinAsMember(user: TestUser, admin: TestUser): Promise<TestUser> {
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)",
  )
    .bind(crypto.randomUUID(), admin.orgId, user.userId, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
}

const revenue = async (user: TestUser) =>
  (await callTool("answer_business_question", { question: "average_order_value" }, user.token)).result.structuredContent.rows[0];

describe("company-scoped sales data", () => {
  it("one company's sales never show up for another company", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo");
    await seedDemoInto(ana.orgId);

    expect(await revenue(ana)).toMatchObject({ orders: 119, revenue: 1127970 });
    // Bo's company has nothing, even though Ana's (and the demo company's) rows sit in the same tables.
    expect(await revenue(bo)).toMatchObject({ orders: 0, revenue: 0 });

    const schema = (await callTool("describe_schema", { table: "orders" }, bo.token)).result.structuredContent;
    expect(schema.tables[0].rowsInYourCompany).toBe(0);
    const compare = (await callTool("compare_designs", { question: "customer_count" }, bo.token)).result.structuredContent;
    expect(compare.normalized).toEqual([{ customers: 0 }]);
  });

  it("a member of the company sees the company's sales", async () => {
    const ana = await signUpTestUser("Ana");
    await seedDemoInto(ana.orgId);
    const bo = await joinAsMember(await signUpTestUser("Bo"), ana);
    expect(await revenue(bo)).toMatchObject({ orders: 119 });
  });
});

describe("list_company_members (admin only)", () => {
  it("lists the company's members for an admin", async () => {
    const ana = await signUpTestUser("Ana");
    await joinAsMember(await signUpTestUser("Bo"), ana);
    const res = await callTool("list_company_members", {}, ana.token);
    const members = res.result.structuredContent.members as { name: string; role: string }[];
    expect(members.map((m) => [m.name, m.role])).toEqual([
      ["Ana", "admin"],
      ["Bo", "member"],
    ]);
  });

  it("refuses a member with a 403-style error", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await joinAsMember(await signUpTestUser("Bo"), ana);
    const res = await callTool("list_company_members", {}, bo.token);
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/^403 Forbidden/);
    expect(res.result.structuredContent).toBeUndefined();
  });
});
