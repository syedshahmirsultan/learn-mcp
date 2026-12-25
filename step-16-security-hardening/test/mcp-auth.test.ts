import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser } from "./auth";
import { rpc, request } from "./rpc";

// /mcp is for signed-in callers only, and every call knows who is calling.

const MODERN_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2026-07-28",
  "Mcp-Method": "tools/list",
};
const toolsList = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

describe("/mcp sign-in", () => {
  it("answers a request without a token with 401 and where to sign in", async () => {
    const res = await exports.default.fetch("http://localhost:8787/mcp", {
      method: "POST",
      headers: MODERN_HEADERS,
      body: toolsList,
    });
    expect(res.status).toBe(401);
    const challenge = res.headers.get("WWW-Authenticate") ?? "";
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain('resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource');
  });

  it("refuses a token that isn't ours", async () => {
    const res = await exports.default.fetch("http://localhost:8787/mcp", {
      method: "POST",
      headers: { ...MODERN_HEADERS, Authorization: "Bearer not-a-real-token" },
      body: toolsList,
    });
    expect(res.status).toBe(401);
  });

  it("refuses our own token when it was made for another audience", async () => {
    const user = await signUpTestUser();
    const token = await accessTokenFor(user.userId, user.orgId, "https://some-other-server.example/mcp");
    const res = await request(1, "tools/list", {}, undefined, token);
    expect(res.status).toBe(401);
  });

  it("refuses a token with no company in it", async () => {
    const user = await signUpTestUser();
    const res = await request(1, "tools/list", {}, undefined, await accessTokenFor(user.userId, undefined));
    expect(res.status).toBe(401);
  });

  it("tells tools who is calling: user and company from the token, role from D1", async () => {
    const user = await signUpTestUser();
    const res = await rpc(1, "tools/call", { name: "whoami", arguments: {} }, "whoami", user.token);
    expect(res.result.structuredContent).toEqual({ userId: user.userId, orgId: user.orgId, role: "admin", tier: "shared" });
  });

  it("sees a demotion on the very next request, with the same token", async () => {
    const user = await signUpTestUser();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1").bind(user.userId).run();
    const res = await rpc(1, "tools/call", { name: "whoami", arguments: {} }, "whoami", user.token);
    expect(res.result.structuredContent.role).toBe("member");
  });

  it("refuses a user who was removed from the company, even with a valid token", async () => {
    const user = await signUpTestUser();
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(user.userId).run();
    const res = await request(1, "tools/list", {}, undefined, user.token);
    expect(res.status).toBe(403);
  });
});
