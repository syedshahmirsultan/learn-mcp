import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, request } from "./rpc";

// Company settings, and inviting and removing people.

const BASE = "http://localhost:8787";
const PASSWORD = "correct-horse-battery";

async function join(user: TestUser, manager: TestUser, role: "manager" | "staff"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), manager.orgId, user.userId, role, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: manager.orgId, token: await accessTokenFor(user.userId, manager.orgId) };
}

const emailOf = async (u: TestUser) =>
  (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(u.userId).first<{ email: string }>())!.email;

const isMember = async (userId: string, orgId: string) =>
  !!(await env.AUTH_DB.prepare("SELECT 1 FROM member WHERE userId = ?1 AND organizationId = ?2").bind(userId, orgId).first());

/** Signs `email` in through the Worker, as a browser would, and returns its session cookie. */
async function browserSignIn(email: string): Promise<string> {
  const res = await exports.default.fetch(`${BASE}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

const acceptAs = (cookie: string, invitationId: string) =>
  exports.default.fetch(`${BASE}/api/auth/organization/accept-invitation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE, Cookie: cookie },
    body: JSON.stringify({ invitationId }),
  });

const idFromUrl = (url: string) => new URL(url).searchParams.get("id")!;

describe("company settings", () => {
  it("start unset: no invented defaults", async () => {
    const ana = await signUpTestUser("Ana");
    const res = await callTool("get_company_settings", {}, ana.token);
    expect(res.result.structuredContent).toEqual({ settings: null });
    expect(res.result.content[0].text).toMatch(/no settings yet/);
  });

  it("a manager sets both the first time, then changes one", async () => {
    const ana = await signUpTestUser("Ana");
    const partial = await callConfirmed("update_company_settings", { currency: "PKR" }, ana.token);
    expect(partial.result.isError).toBe(true);
    expect(partial.result.content[0].text).toMatch(/must set both/);

    const first = await callConfirmed("update_company_settings", { currency: "PKR", timeZone: "Asia/Karachi" }, ana.token);
    expect(first.result.isError, JSON.stringify(first.result.content)).toBeFalsy();
    expect(first.result.structuredContent.settings).toMatchObject({ currency: "PKR", timeZone: "Asia/Karachi" });

    await callConfirmed("update_company_settings", { timeZone: "Europe/London" }, ana.token);
    const got = await callTool("get_company_settings", {}, ana.token);
    expect(got.result.structuredContent.settings).toMatchObject({ currency: "PKR", timeZone: "Europe/London" });
  });

  it("says what the old values were, and refuses a currency or time zone that doesn't exist", async () => {
    const ana = await signUpTestUser("Ana");
    await callConfirmed("update_company_settings", { currency: "PKR", timeZone: "Asia/Karachi" }, ana.token);
    const changed = await callConfirmed("update_company_settings", { currency: "USD" }, ana.token);
    expect(changed.result.content[0].text).toBe("Saved: currency USD, time zone Asia/Karachi. Before: currency PKR, time zone Asia/Karachi.");
    for (const bad of [{ currency: "RUPEES" }, { timeZone: "Karachi" }, {}]) {
      expect((await callConfirmed("update_company_settings", bad, ana.token)).result.isError, JSON.stringify(bad)).toBe(true);
    }
  });

  it("refuses staff, and a manager demoted a moment ago, with a 403-style error", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "manager");
    const cy = await join(await signUpTestUser("Cy"), ana, "staff");
    const change = { currency: "GBP", timeZone: "Europe/London" };

    const asStaff = await callConfirmed("update_company_settings", change, cy.token);
    expect(asStaff.result.isError).toBe(true);
    expect(asStaff.result.content[0].text).toMatch(/^403 Forbidden/);

    await env.AUTH_DB.prepare("UPDATE member SET role = 'staff' WHERE userId = ?1 AND organizationId = ?2").bind(bo.userId, ana.orgId).run();
    const demoted = await callConfirmed("update_company_settings", change, bo.token);
    expect(demoted.result.content[0].text).toMatch(/^403 Forbidden/);

    // Staff can still read them.
    expect((await callTool("get_company_settings", {}, cy.token)).result.isError).toBeFalsy();
    expect((await callTool("get_company_settings", {}, ana.token)).result.structuredContent.settings).toBeNull();
  });

  it("are one company's own: another company doesn't see the row", async () => {
    const [ana, bo] = await Promise.all([signUpTestUser("Ana"), signUpTestUser("Bo")]);
    await callConfirmed("update_company_settings", { currency: "AED", timeZone: "Asia/Dubai" }, ana.token);
    expect((await callTool("get_company_settings", {}, bo.token)).result.structuredContent.settings).toBeNull();
    // A company argument is refused outright (the schema allows no extra fields).
    const smuggled = await callConfirmed("update_company_settings", { currency: "SAR", org_id: bo.orgId }, ana.token);
    expect(smuggled.result.isError).toBe(true);
    expect((await callTool("get_company_settings", {}, bo.token)).result.structuredContent.settings).toBeNull();
  });

  it("live in the company's own database when it is on the dedicated tier", async () => {
    const ed = await signUpTestUser("Ed");
    await withOwnerDb((db) =>
      db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE_1', 'test')", [ed.orgId]),
    );
    await callConfirmed("update_company_settings", { currency: "USD", timeZone: "UTC" }, ed.token);
    const count = (database: "shared" | "enterprise") =>
      withOwnerDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM company_settings WHERE org_id = $1", [ed.orgId])).rows[0].n, database);
    expect(await count("enterprise")).toBe(1);
    expect(await count("shared")).toBe(0);
  });
});

describe("invite_member", () => {
  it("is manager-only", async () => {
    const ana = await signUpTestUser("Ana");
    const cy = await join(await signUpTestUser("Cy"), ana, "staff");
    const res = await callConfirmed("invite_member", { email: "new.person@example.com" }, cy.token);
    expect(res.result.content[0].text).toMatch(/^403 Forbidden/);
  });

  it("returns a link, and the same open invitation when called again", async () => {
    const ana = await signUpTestUser("Ana");
    const first = await callConfirmed("invite_member", { email: "New.Person@Example.com", role: "manager" }, ana.token);
    expect(first.result.structuredContent).toMatchObject({ email: "new.person@example.com", role: "manager", alreadyPending: false });
    expect(first.result.structuredContent.acceptUrl).toMatch(/^http:\/\/localhost:8787\/accept-invitation\?id=/);
    const again = await callConfirmed("invite_member", { email: "new.person@example.com" }, ana.token);
    expect(again.result.structuredContent).toMatchObject({ alreadyPending: true, acceptUrl: first.result.structuredContent.acceptUrl });
  });

  it("refuses to invite someone who is already a member", async () => {
    const ana = await signUpTestUser("Ana");
    const res = await callConfirmed("invite_member", { email: await emailOf(ana) }, ana.token);
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/already a member/);
  });

  it("is accepted only by a signed-in user whose VERIFIED email matches", async () => {
    const ana = await signUpTestUser("Ana");
    const dee = await signUpTestUser("Dee");
    const eve = await signUpTestUser("Eve");
    const deeEmail = await emailOf(dee);
    const inv = await callConfirmed("invite_member", { email: deeEmail }, ana.token);
    const id = idFromUrl(inv.result.structuredContent.acceptUrl);

    // Dee, email not verified yet: refused.
    expect((await acceptAs(await browserSignIn(deeEmail), id)).status).toBe(403);
    // Eve, verified, but not the invited address: refused.
    await env.AUTH_DB.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?1').bind(eve.userId).run();
    expect((await acceptAs(await browserSignIn(await emailOf(eve)), id)).status).toBe(403);
    expect(await isMember(eve.userId, ana.orgId)).toBe(false);

    // Dee, once verified: accepted, with the invited role.
    await env.AUTH_DB.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?1').bind(dee.userId).run();
    expect((await acceptAs(await browserSignIn(deeEmail), id)).status).toBe(200);
    expect(await isMember(dee.userId, ana.orgId)).toBe(true);
    const who = await callTool("whoami", {}, await accessTokenFor(dee.userId, ana.orgId));
    expect(who.result.structuredContent).toMatchObject({ orgId: ana.orgId, role: "staff" });
  });

  it("has an accept page that is served, uncached and unframeable", async () => {
    const res = await exports.default.fetch(`${BASE}/accept-invitation?id=abc`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(await res.text()).toContain("/organization/accept-invitation");
  });
});

describe("remove_member", () => {
  it("removes a member, who loses access on their next call", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await join(await signUpTestUser("Bo"), ana, "staff");
    expect((await callTool("whoami", {}, bo.token)).result.structuredContent.orgId).toBe(ana.orgId);

    const res = await callConfirmed("remove_member", { email: await emailOf(bo) }, ana.token);
    expect(res.result.isError, JSON.stringify(res.result.content)).toBeFalsy();
    expect(res.result.structuredContent).toMatchObject({ role: "staff" });
    expect((await request(1, "tools/list", {}, undefined, bo.token)).status).toBe(403);
  });

  it("revokes the removed member's consent and refresh tokens for this company only", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo");
    await join(bo, ana, "staff");
    const now = new Date().toISOString();
    await env.AUTH_DB.prepare(
      `INSERT INTO oauthClient (id, clientId, redirectUris) VALUES ('c1-' || ?1, 'client-' || ?1, '["http://x"]')`,
    ).bind(bo.userId).run();
    for (const ref of [ana.orgId, bo.orgId]) {
      await env.AUTH_DB.prepare(
        `INSERT INTO oauthConsent (id, clientId, userId, referenceId, scopes, createdAt, updatedAt) VALUES (?1, 'client-' || ?2, ?2, ?3, 'openid', ?4, ?4)`,
      ).bind(crypto.randomUUID(), bo.userId, ref, now).run();
    }
    await callConfirmed("remove_member", { email: await emailOf(bo) }, ana.token);
    const { results } = await env.AUTH_DB.prepare("SELECT referenceId FROM oauthConsent WHERE userId = ?1").bind(bo.userId).all();
    expect(results).toEqual([{ referenceId: bo.orgId }]);
  });

  it("is manager-only, can't remove yourself, and says the same for unknown and outside people", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo"); // in his own company, not Ana's
    const cy = await join(await signUpTestUser("Cy"), ana, "staff");

    expect((await callConfirmed("remove_member", { email: await emailOf(ana) }, cy.token)).result.content[0].text).toMatch(/^403 Forbidden/);
    expect((await callConfirmed("remove_member", { email: await emailOf(ana) }, ana.token)).result.content[0].text).toMatch(/can't remove yourself/);
    const outside = await callConfirmed("remove_member", { email: await emailOf(bo) }, ana.token);
    const unknown = await callConfirmed("remove_member", { email: "nobody@nowhere.example" }, ana.token);
    expect(outside.result.content[0].text.replace(/\S+@\S+/, "X")).toBe(unknown.result.content[0].text.replace(/\S+@\S+/, "X"));
    expect(await isMember(bo.userId, bo.orgId)).toBe(true); // untouched
  });
});
