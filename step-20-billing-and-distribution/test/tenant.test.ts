import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  requiresRole,
  resolveTenant,
  tenantEnvelope,
  tenantFromAuthInfo,
  tenantKey,
  tenantObjectName,
  type TenantContext,
} from "../src/tenant";
import { signUpTestUser } from "./auth";

// Unit tests for the tenant module (src/tenant): the context, the helpers
// that put the company into every name, and the per-request resolve step.

const ctx: TenantContext = {
  orgId: "org_A1",
  userId: "user_42",
  role: "member",
  tier: "shared",
  placement: { tier: "shared" },
  plan: "free",
  requestId: "req-1",
};

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe("org:org_A1:settings");
    expect(tenantKey(ctx, "report", "2026-12")).toBe("org:org_A1:report:2026-12");
  });

  it("gives two companies different keys for the same name", () => {
    expect(tenantKey({ orgId: "org_A1" }, "settings")).not.toBe(tenantKey({ orgId: "org_B2" }, "settings"));
  });

  it("refuses a part that could smuggle in another company", () => {
    expect(() => tenantKey(ctx, "x:org:org_B2")).toThrow();
    expect(() => tenantKey(ctx, "")).toThrow();
    expect(() => tenantKey(ctx)).toThrow();
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names a Durable Object by company and user", () => {
    expect(tenantObjectName(ctx)).toBe("org:org_A1:user:user_42");
  });

  it("differs for the same user in another company", () => {
    expect(tenantObjectName({ ...ctx, orgId: "org_B2" })).not.toBe(tenantObjectName(ctx));
  });

  it("refuses IDs that contain the separator", () => {
    expect(() => tenantObjectName({ orgId: "org_A1", userId: "u:org:org_B2" })).toThrow();
  });
});

describe("tenantEnvelope", () => {
  it("carries exactly the company, user and request, and nothing else (no role)", () => {
    expect(tenantEnvelope(ctx)).toEqual({ orgId: "org_A1", userId: "user_42", requestId: "req-1" });
  });
});

describe("requiresRole", () => {
  it("lets anyone do member things", () => {
    expect(requiresRole(ctx, "member")).toBeNull();
  });
  it("refuses a member an admin action with a 403-style message", () => {
    expect(requiresRole(ctx, "admin")).toMatch(/^403 Forbidden/);
  });
  it("lets an admin do admin things", () => {
    expect(requiresRole({ ...ctx, role: "admin" }, "admin")).toBeNull();
  });
});

describe("resolveTenant", () => {
  it("builds the context from the token's sub and org_id and the member table", async () => {
    const user = await signUpTestUser();
    const result = await resolveTenant(env.AUTH_DB, { sub: user.userId, org_id: user.orgId }, "req-xyz");
    expect(result).toEqual({
      ctx: { orgId: user.orgId, userId: user.userId, role: "admin", tier: "shared", placement: { tier: "shared" }, plan: "team", requestId: "req-xyz" },
    });
  });

  it("gives each request its own request ID", async () => {
    const user = await signUpTestUser();
    const claims = { sub: user.userId, org_id: user.orgId };
    const [a, b] = await Promise.all([resolveTenant(env.AUTH_DB, claims), resolveTenant(env.AUTH_DB, claims)]);
    if (!("ctx" in a) || !("ctx" in b)) throw new Error("expected a context");
    expect(a.ctx.requestId).not.toBe(b.ctx.requestId);
  });

  it("refuses a token with no company (401)", async () => {
    const user = await signUpTestUser();
    expect(await resolveTenant(env.AUTH_DB, { sub: user.userId })).toMatchObject({ refusal: { status: 401 } });
  });

  it("refuses a company the user doesn't belong to (403)", async () => {
    const [ana, bo] = await Promise.all([signUpTestUser("Ana"), signUpTestUser("Bo")]);
    expect(await resolveTenant(env.AUTH_DB, { sub: ana.userId, org_id: bo.orgId })).toMatchObject({
      refusal: { status: 403 },
    });
  });

  it("reads the role now, not when the token was made", async () => {
    const user = await signUpTestUser();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1").bind(user.userId).run();
    const result = await resolveTenant(env.AUTH_DB, { sub: user.userId, org_id: user.orgId });
    expect(result).toMatchObject({ ctx: { role: "member" } });
  });

  it("returns a frozen context, so no handler can change the company mid-request", async () => {
    const user = await signUpTestUser();
    const result = await resolveTenant(env.AUTH_DB, { sub: user.userId, org_id: user.orgId });
    if (!("ctx" in result)) throw new Error("expected a context");
    expect(Object.isFrozen(result.ctx)).toBe(true);
  });
});

describe("tenantFromAuthInfo", () => {
  it("fails closed when the request has no tenant context", () => {
    expect(() => tenantFromAuthInfo(undefined)).toThrow();
    expect(() => tenantFromAuthInfo({ token: "t", clientId: "c", scopes: [] })).toThrow();
  });
});
