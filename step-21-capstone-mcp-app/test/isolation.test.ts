import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool } from "./rpc";
import { saveSettings } from "./two-companies";

// A company's data belongs to the company: everyone in it sees it, nobody
// outside it does. Only managers can list its members.

/** Adds `user` to `manager`'s company as staff, and returns a token for that company. */
async function joinAsStaff(user: TestUser, manager: TestUser): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
    .bind(crypto.randomUUID(), manager.orgId, user.userId, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: manager.orgId, token: await accessTokenFor(user.userId, manager.orgId) };
}

const settings = async (user: TestUser) => (await callTool("get_company_settings", {}, user.token)).result.structuredContent.settings;

describe("company-scoped data", () => {
  it("is seen by the company's manager and staff, and by no other company", async () => {
    const [ana, bo, cy] = await Promise.all([signUpTestUser("Ana"), signUpTestUser("Bo"), signUpTestUser("Cy")]);
    await saveSettings(ana, { currency: "PKR", timeZone: "Asia/Karachi" });
    const cyAtAnas = await joinAsStaff(cy, ana);
    expect(await settings(ana)).toMatchObject({ currency: "PKR", timeZone: "Asia/Karachi" });
    expect(await settings(cyAtAnas)).toEqual(await settings(ana));
    // Bo's company has none, and neither has Cy's own, even though Ana's row sits in the same table.
    expect(await settings(bo)).toBeNull();
    expect(await settings(cy)).toBeNull();
  });
});

describe("list_company_members (managers only)", () => {
  it("lists the company's people for a manager, managers first", async () => {
    const ana = await signUpTestUser("Zara");
    await joinAsStaff(await signUpTestUser("Bo"), ana);
    const res = await callTool("list_company_members", {}, ana.token);
    const members = res.result.structuredContent.members as { name: string; role: string }[];
    expect(members.map((m) => [m.name, m.role])).toEqual([
      ["Zara", "manager"],
      ["Bo", "staff"],
    ]);
  });

  it("refuses staff with a 403-style error", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await joinAsStaff(await signUpTestUser("Bo"), ana);
    const res = await callTool("list_company_members", {}, bo.token);
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/^403 Forbidden/);
    expect(res.result.structuredContent).toBeUndefined();
  });

  it("a role the database has but we don't know gives no rights", async () => {
    const ana = await signUpTestUser("Ana");
    for (const role of ["owner", "admin", "Manager", "staff,manager", ""]) {
      await env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2").bind(role, ana.userId).run();
      expect((await callTool("whoami", {}, ana.token)).result.structuredContent.role, role).toBe("staff");
      expect((await callTool("list_company_members", {}, ana.token)).result.content[0].text, role).toMatch(/^403 Forbidden/);
    }
  });
});
