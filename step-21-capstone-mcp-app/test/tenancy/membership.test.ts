import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser } from "../auth";
import { widgetUri } from "../../src/widgets/resources";
import { callConfirmed, callTool, request } from "../rpc";
import { companies, expectNoneOf } from "./companies";

beforeAll(async () => {
  await companies();
}, 600_000);

// Switching to a company the user doesn't belong to, and access after removal.

const BASE = "http://localhost:8787";
const RPCS = [
  ["tools/list", {}],
  ["tools/call", { name: "whoami", arguments: {} }],
  ["tools/call", { name: "get_company_settings", arguments: {} }],
  ["resources/list", {}],
  ["resources/read", { uri: widgetUri("plan-usage") }],
] as const;

async function expectRefusedEverywhere(token: string, status: number): Promise<void> {
  for (const [method, params] of RPCS) {
    const name = "name" in params ? params.name : "uri" in params ? params.uri : undefined;
    expect((await request(1, method, params, name, token)).status, method).toBe(status);
  }
}

describe("switching to a company the user doesn't belong to", () => {
  it("a token naming B, for a user of A only, is refused for tools and resources", async () => {
    const { a, b } = await companies();
    // Signed with the server's own keys: what a bug in the token endpoint would mint.
    await expectRefusedEverywhere(await accessTokenFor(a.manager.userId, b.manager.orgId), 403);
  });

  it("no tool switches company, and whoami names only the one in the token", async () => {
    const { a, b } = await companies();
    const tools = (await request(1, "tools/list", {}, undefined, a.manager.token).then((r) => r.text())).toLowerCase();
    expect(tools).not.toMatch(/"name":"(switch|set|change|select)_(company|org|organization|tenant)/);
    const mine = await callTool("whoami", {}, a.manager.token);
    expect(mine.result.structuredContent.orgId).toBe(a.manager.orgId);
    expectNoneOf(b, mine, "whoami");
  });

  it("in the browser, setting B as the active company is refused for a user of A", async () => {
    const { a, b } = await companies();
    const email = (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(a.manager.userId).first<{ email: string }>())!.email;
    const signIn = await exports.default.fetch(`${BASE}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE },
      body: JSON.stringify({ email, password: "correct-horse-battery" }),
    });
    const cookie = signIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const res = await exports.default.fetch(`${BASE}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie },
      body: JSON.stringify({ organizationId: b.manager.orgId }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.text()).not.toContain("Zbravo");
  });
});

describe("access after removal", () => {
  it("a member removed from a company is refused on the next call, with the same token, everywhere", async () => {
    const { b } = await companies();
    const extra = await signUpTestUser("Removed later");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
      .bind(crypto.randomUUID(), b.manager.orgId, extra.userId, new Date().toISOString())
      .run();
    const token = await accessTokenFor(extra.userId, b.manager.orgId);
    expect((await callTool("whoami", {}, token)).result.structuredContent.orgId).toBe(b.manager.orgId);

    const email = (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(extra.userId).first<{ email: string }>())!.email;
    const removed = await callConfirmed("remove_member", { email }, b.manager.token);
    expect(removed.result.isError, JSON.stringify(removed.result.content)).toBeFalsy();

    await expectRefusedEverywhere(token, 403);
    // Their own company still works.
    expect((await callTool("whoami", {}, extra.token)).result.structuredContent.orgId).toBe(extra.orgId);
  });

  it("a manager of B removed by hand from D1 loses the manager's tools and data at once", async () => {
    const { b } = await companies();
    const other = await signUpTestUser("Second manager");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'manager', ?4)")
      .bind(crypto.randomUUID(), b.manager.orgId, other.userId, new Date().toISOString())
      .run();
    const token = await accessTokenFor(other.userId, b.manager.orgId);
    expect((await callTool("list_company_members", {}, token)).result.isError).toBeFalsy();
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(other.userId, b.manager.orgId).run();
    await expectRefusedEverywhere(token, 403);
  });
});
