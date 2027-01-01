import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { authInfoFor, withoutCredentials } from "../src/auth/access-token";
import { SCOPES, SIGN_IN_SCOPES, type Scope } from "../src/auth/scopes";
import type { TenantContext } from "../src/tenant";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { everyTool, request, rpc } from "./rpc";

// What a connected app may do: the scopes in its token. And what stays a
// matter of the person's role, whatever the token says.

const BASE = "http://localhost:8787";
const RESOURCE = `${BASE}/mcp`;

/** The scope each tool needs. A new tool must be added here, or the first test fails. */
const TOOLS: Record<Scope, string[]> = {
  "inventory:read": ["whoami", "get_company_settings", "get_my_plan", "show_stock", "list_stock_movements", "list_suppliers", "list_purchase_orders", "show_purchase_order", "show_dashboard", "open_reorder_form"],
  "inventory:write": ["record_stock_movement", "record_stock_counts", "save_draft_order", "receive_delivery"],
  "purchasing:manage": ["save_products", "save_supplier", "place_purchase_order", "cancel_purchase_order"],
  "company:admin": ["list_company_members", "invite_member", "remove_member", "update_company_settings", "upgrade_plan"],
};

let ana: TestUser; // a manager of her own company
beforeAll(async () => {
  ana = await signUpTestUser("Ana");
});

/** Ana's token with only these scopes. */
const tokenWith = (...scopes: string[]) => accessTokenFor(ana.userId, ana.orgId, undefined, undefined, { scope: ["openid", ...scopes].join(" ") });
const call = (tool: string, token: string, args: object = {}) => request(1, "tools/call", { name: tool, arguments: args }, tool, token);

async function expectMissing(res: Response, scope: Scope, alreadyGranted: Scope[] = []) {
  expect(res.status).toBe(403);
  const challenge = res.headers.get("WWW-Authenticate") ?? "";
  expect(challenge).toMatch(/^Bearer error="insufficient_scope"/);
  expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  // The missing one, and what the app has already, so it doesn't lose that.
  expect(/ scope="([^"]*)"/.exec(challenge)?.[1].split(" ").sort()).toEqual([scope, ...alreadyGranted].sort());
  expect(await res.json()).toMatchObject({ error: "insufficient_scope", error_description: expect.stringContaining(scope) });
}

describe("a scope per tool", { timeout: 180_000 }, () => {
  it("every tool the server has names its scope, and is refused without it", async () => {
    const listed = { result: await everyTool(await tokenWith()) };
    expect(listed.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.values(TOOLS).flat().sort());

    for (const scope of SCOPES) {
      const none = await tokenWith();
      const others = SCOPES.filter((s) => s !== scope);
      const allButThis = await tokenWith(...others);
      for (const tool of TOOLS[scope]) {
        await expectMissing(await call(tool, none), scope);
        await expectMissing(await call(tool, allButThis), scope, others);
      }
    }
  });

  it("the tool list says which scope each tool needs, so an app can ask for it first", async () => {
    const listed = { result: await everyTool(await tokenWith()) };
    for (const tool of listed.result.tools as { name: string; _meta?: Record<string, unknown> }[]) {
      const scope = SCOPES.find((s) => (TOOLS[s] as readonly string[]).includes(tool.name));
      expect(tool._meta?.securitySchemes, tool.name).toEqual([{ type: "oauth2", scopes: [scope] }]);
    }
    // A tool with a widget keeps pointing at it.
    expect(listed.result.tools.find((t: { name: string }) => t.name === "get_my_plan")._meta.ui.resourceUri).toMatch(/^ui:/);
  });

  it("the one scope is enough, and nothing ran without it", async () => {
    const settings = { currency: "PKR", timeZone: "Asia/Karachi" };
    await expectMissing(await call("update_company_settings", await tokenWith("inventory:read"), settings), "company:admin", ["inventory:read"]);
    const read = await rpc(1, "tools/call", { name: "get_company_settings", arguments: {} }, "get_company_settings", await tokenWith("inventory:read"));
    expect(read.result.isError).toBeFalsy();
    expect(JSON.stringify(read.result.structuredContent)).not.toContain("PKR");
    expect((await call("list_company_members", await tokenWith("company:admin"))).status).toBe(200);
  });

  it("a scope never replaces the role: staff who allowed company:admin is still refused", async () => {
    const ben = await signUpTestUser("Ben");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, ben.userId, new Date().toISOString())
      .run();
    const token = await accessTokenFor(ben.userId, ana.orgId); // every scope
    const res = await rpc(1, "tools/call", { name: "invite_member", arguments: { email: "x@example.com" } }, "invite_member", token);
    // Not an HTTP 403: asking for more scopes would not help him.
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("only managers of the company can do this");
  });
});

describe("a scope for the methods that aren't tools", { timeout: 120_000 }, () => {
  it("resources/read of anything but a widget needs inventory:read, even when there is no such resource", async () => {
    const others = SCOPES.filter((s) => s !== "inventory:read");
    const uri = "inventory://anything";
    await expectMissing(await request(1, "resources/read", { uri }, uri, await tokenWith(...others)), "inventory:read", others);
  });

  it("so do the skills: a list, one skill, and its file", async () => {
    const others = SCOPES.filter((s) => s !== "inventory:read");
    const uri = "skill://stockroom/weekly-reorder-review/SKILL.md";
    for (const [method, params, name] of [["skills/list", {}, undefined], ["skills/get", { uri }, undefined], ["resources/read", { uri }, uri]] as const) {
      await expectMissing(await request(1, method, params, name, await tokenWith(...others)), "inventory:read", others);
      expect((await request(1, method, params, name, await tokenWith("inventory:read"))).status, method).toBe(200);
    }
  });

  it("an older client can't get around it: no Mcp-Method header, or several messages at once", async () => {
    const headers = { Authorization: `Bearer ${await tokenWith()}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
    const read = { jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "inventory://anything" } };
    const tool = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "whoami", arguments: {} } };
    for (const body of [read, [list, read], tool]) {
      const res = await exports.default.fetch("http://example.com/mcp", { method: "POST", headers, body: JSON.stringify(body) });
      await expectMissing(res, "inventory:read");
    }
  });

  it("what holds no company data stays open, so an app can see what it could ask for", async () => {
    const none = await tokenWith();
    for (const method of ["tools/list", "resources/list"]) expect((await request(1, method, {}, undefined, none)).status, method).toBe(200);
    const widget = "ui://stockroom/plan-usage.html";
    expect((await request(1, "resources/read", { uri: widget }, widget, none)).status).toBe(200);
  });
});

describe("401: sign in (again)", () => {
  it("says where to sign in and what to ask for first", async () => {
    const res = await exports.default.fetch(RESOURCE, { method: "POST", body: "{}" });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
    expect(challenge).toContain('scope="inventory:read"');
  });

  it("does so too for a token with no company", async () => {
    const res = await request(1, "tools/list", {}, undefined, await accessTokenFor(ana.userId, undefined));
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer error="invalid_token"/);
    expect(challenge).toContain("resource_metadata=");
  });

  it("someone removed from the company gets a 403 that doesn't ask for more scopes", async () => {
    const cem = await signUpTestUser("Cem");
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(cem.userId).run();
    const res = await request(1, "tools/list", {}, undefined, cem.token);
    expect(res.status).toBe(403);
    expect(res.headers.get("WWW-Authenticate")).toBeNull();
  });
});

describe("the user's token stays at the door", { timeout: 120_000 }, () => {
  it("the MCP server gets neither the token nor the headers that carry it", async () => {
    const info = authInfoFor({ exp: 1, azp: "app", scope: "openid  inventory:read" }, RESOURCE, {} as TenantContext);
    expect(info).toMatchObject({ token: "", clientId: "app", scopes: ["openid", "inventory:read"] });
    const clean = withoutCredentials(
      new Request(RESOURCE, { method: "POST", body: "{}", headers: { Authorization: "Bearer secret", DPoP: "proof", Cookie: "session=1", "Mcp-Method": "tools/list" } }),
    );
    expect([...clean.headers].filter(([, v]) => /secret|proof|session/.test(v))).toEqual([]);
    expect(clean.headers.get("Mcp-Method")).toBe("tools/list");
    expect(await clean.text()).toBe("{}");
  });

});

/** Connects an app the way Claude does: register, sign in, choose the company, allow, and swap the code for a token. */
async function connect(scope: string): Promise<{ scope: string; access_token: string }> {
  const ip = { "CF-Connecting-IP": `203.0.113.${Math.floor(Math.random() * 250)}` };
  const json = { "Content-Type": "application/json", Origin: BASE, ...ip };
  const post = (path: string, body: object, cookie = "") =>
    exports.default.fetch(`${BASE}/api/auth${path}`, { method: "POST", headers: { ...json, Cookie: cookie }, body: JSON.stringify(body) });
  const redirect = "https://app.stockroom-test.com/callback";

  const { client_id } = (await (
    await post("/oauth2/register", { client_name: "Scope test", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] })
  ).json()) as { client_id: string };

  const signUp = await post("/sign-up/email", { name: "Dee", email: `dee-${crypto.randomUUID()}@example.com`, password: "correct-horse-battery" });
  let cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const { user } = (await signUp.json()) as { user: { id: string } };
  const org = await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ?1").bind(user.id).first<{ id: string }>();

  const verifier = "a-verifier-that-is-long-enough-for-pkce-0123456789";
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const query = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirect, scope, state: "s", resource: RESOURCE,
    code_challenge: Buffer.from(hash).toString("base64url"), code_challenge_method: "S256",
  });
  const start = await exports.default.fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, { redirect: "manual", headers: { Cookie: cookie, ...ip } });
  const picker = new URL(start.headers.get("Location")!, BASE);
  expect(picker.pathname).toBe("/select-company");

  const chosen = await post("/organization/set-active", { organizationId: org!.id }, cookie);
  cookie = [cookie, ...chosen.headers.getSetCookie().map((c) => c.split(";")[0])].join("; ");
  const next = (await (await post("/oauth2/continue", { postLogin: true, oauth_query: picker.search.slice(1) }, cookie)).json()) as { url: string };
  const consent = new URL(next.url, BASE);
  expect(consent.pathname).toBe("/consent");
  expect(consent.searchParams.get("scope")).toBe(scope); // what the consent page explains

  const allowed = (await (await post("/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) }, cookie)).json()) as { url: string };
  const res = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...ip },
    body: new URLSearchParams({ grant_type: "authorization_code", code: new URL(allowed.url).searchParams.get("code")!, redirect_uri: redirect, client_id, code_verifier: verifier, resource: RESOURCE }),
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe("a real sign-in", { timeout: 120_000 }, () => {
  it("gives a token with only the scopes the user allowed, and it works for those alone", async () => {
    const { scope, access_token } = await connect("inventory:read offline_access");
    expect(scope.split(" ").sort()).toEqual(["inventory:read", "offline_access"]);
    expect((await call("whoami", access_token)).status).toBe(200);
    await expectMissing(await call("invite_member", access_token, { email: "x@example.com" }), "company:admin", ["inventory:read"]);
  });

  it("works with openid too, whose token has a second audience of our own", async () => {
    const { access_token } = await connect("openid inventory:read");
    expect((await call("whoami", access_token)).status).toBe(200);
  });

  it("the discovery documents list the scopes, and the consent page has words for each", async () => {
    const get = async (path: string) => exports.default.fetch(BASE + path);
    const resource = (await (await get("/.well-known/oauth-protected-resource/mcp")).json()) as { scopes_supported: string[] };
    expect(resource.scopes_supported.sort()).toEqual([...SCOPES].sort());
    const page = await (await get("/consent")).text();
    for (const scope of [...SCOPES, ...SIGN_IN_SCOPES]) expect(page).toContain(`"${scope}":`);
    expect(page).not.toContain("can't change anything");
  });
});
