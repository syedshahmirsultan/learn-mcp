import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BROWSER_COMPANY_ROUTES } from "../src/auth/create-auth";
import { getAuth } from "../src/auth";

// SECURITY.md, R6 and R9: what a signed-in browser may do. The company tools
// have scopes, confirmations, limits and an audit log. The auth library's own
// routes for the same work have none of them, so they are closed.

const BASE = "http://localhost:8787";
const headers = { "Content-Type": "application/json", Origin: BASE, "CF-Connecting-IP": "203.0.113.77" };
let cookie = "";
let userId = "";
let orgId = "";

const call = (method: string, path: string, body?: object) =>
  exports.default.fetch(`${BASE}/api/auth${path}`, { method, headers: { ...headers, Cookie: cookie }, body: body && JSON.stringify(body) });

beforeAll(async () => {
  // A manager of their own company, signed in with a browser session.
  const res = await call("POST", "/sign-up/email", { name: "Ada", email: `ada-${crypto.randomUUID()}@example.com`, password: "correct-horse-battery" });
  cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  userId = ((await res.json()) as { user: { id: string } }).user.id;
  orgId = (await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ?1").bind(userId).first<{ id: string }>())!.id;
}, 60_000);

describe("the auth library's company routes", { timeout: 60_000 }, () => {
  it("are all closed, even to a manager, except the ones our pages use", async () => {
    // Every route the installed plugin has, so one added by an update is tested too.
    const routes = Object.values(getAuth().api as unknown as Record<string, { path?: string; options?: { method?: string | string[] } }>)
      .filter((e) => e.path?.startsWith("/organization/"))
      .map((e) => ({ path: e.path!, method: [e.options?.method ?? "POST"].flat()[0] }));
    expect(routes.length).toBeGreaterThan(15);
    for (const { path, method } of routes) {
      const res = await call(method, path, method === "GET" ? undefined : { organizationId: orgId });
      if (BROWSER_COMPANY_ROUTES.has(path)) expect(res.status, path).not.toBe(404);
      else expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it("a real attempt to invite, promote or remove somebody changes nothing", async () => {
    const other = crypto.randomUUID();
    await env.AUTH_DB.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?1, ?1, ?2, 1, ?3, ?3)').bind(other, `${other}@example.com`, new Date().toISOString()).run();
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?1, 'staff', ?3)").bind(other, orgId, new Date().toISOString()).run();
    for (const [path, body] of [
      ["/organization/remove-member", { memberIdOrEmail: other, organizationId: orgId }],
      ["/organization/update-member-role", { memberId: other, role: "manager", organizationId: orgId }],
      ["/organization/invite-member", { email: "x@example.com", role: "manager", organizationId: orgId }],
      // The same route written another way.
      ["/organization/remove-member/", { memberIdOrEmail: other, organizationId: orgId }],
      ["//organization/remove-member", { memberIdOrEmail: other, organizationId: orgId }],
      ["/organization/%72emove-member", { memberIdOrEmail: other, organizationId: orgId }],
    ] as const) {
      expect((await call("POST", path, body)).status, path).toBe(404);
    }
    const member = await env.AUTH_DB.prepare("SELECT role FROM member WHERE id = ?1").bind(other).first<{ role: string }>();
    expect(member?.role).toBe("staff");
    expect(await env.AUTH_DB.prepare("SELECT 1 FROM invitation WHERE organizationId = ?1").bind(orgId).first()).toBeNull();
  });
});

describe("the pages still get what they show", { timeout: 60_000 }, () => {
  it("the company's name, without the emails of its members", async () => {
    const set = await call("POST", "/organization/set-active", { organizationId: orgId });
    expect(set.status).toBe(200);
    const session = (await (await call("GET", "/get-session")).json()) as { session: { activeOrganizationId: string } };
    expect(session.session.activeOrganizationId).toBe(orgId);
    const list = await (await call("GET", "/organization/list")).text();
    expect((JSON.parse(list) as { id: string; name: string }[]).find((c) => c.id === orgId)?.name).toBe("Ada's company");
    expect(list).not.toContain("@");
  });

  it("the consent page names the site behind the app, and checks the company again before allowing", async () => {
    const page = await (await exports.default.fetch(`${BASE}/consent`)).text();
    expect(page).toContain("we haven't checked it");
    expect(page).toContain("Its description comes from ");
    expect(page).toContain("(await chosen()) !== shown");
    expect(page).not.toContain("get-full-organization");
    // The app's own words are only ever put in as text.
    expect(page).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write/);
  });
});
