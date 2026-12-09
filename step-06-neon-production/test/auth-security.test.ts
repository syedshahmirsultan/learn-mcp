import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair, SignJWT } from "jose";
import { accessTokenFor, signUpTestUser } from "./auth";
import { request } from "./rpc";

const BASE = "http://localhost:8787";
const RESOURCE = `${BASE}/mcp`;

afterEach(() => vi.restoreAllMocks());

describe("access token checks on /mcp", () => {
  it("refuses an expired token", async () => {
    const user = await signUpTestUser();
    const expired = await accessTokenFor(user.userId, user.orgId, RESOURCE, Math.floor(Date.now() / 1000) - 60);
    expect((await request(1, "tools/list", {}, undefined, expired)).status).toBe(401);
  });

  it("refuses a token signed with someone else's key", async () => {
    const user = await signUpTestUser();
    const { privateKey } = await generateKeyPair("EdDSA");
    const forged = await new SignJWT({ org_id: user.orgId, scope: "openid" })
      .setProtectedHeader({ alg: "EdDSA" })
      .setSubject(user.userId)
      .setIssuer(`${BASE}/api/auth`)
      .setAudience(RESOURCE)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    expect((await request(1, "tools/list", {}, undefined, forged)).status).toBe(401);
  });

  it("refuses an unsigned token (alg: none)", async () => {
    const user = await signUpTestUser();
    const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${b64({ alg: "none", typ: "JWT" })}.${b64({
      sub: user.userId,
      org_id: user.orgId,
      iss: `${BASE}/api/auth`,
      aud: RESOURCE,
      iat: now,
      exp: now + 3600,
    })}.`;
    expect((await request(1, "tools/list", {}, undefined, unsigned)).status).toBe(401);
  });

  it("refuses a token sent in the URL instead of the Authorization header", async () => {
    const user = await signUpTestUser();
    const res = await exports.default.fetch(`${BASE}/mcp?access_token=${user.token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
  });
});

/** Registers a public client the way DCR does, and returns its client_id. */
async function registerClient(redirectUris: string[]) {
  return exports.default.fetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.7" },
    body: JSON.stringify({
      client_name: "Redirect test",
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
}

function authorize(clientId: string, redirectUri: string) {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "openid",
    state: "s",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: RESOURCE,
  });
  return exports.default.fetch(`${BASE}/api/auth/oauth2/authorize?${q}`, { redirect: "manual" });
}

describe("redirect URIs", () => {
  it("only sends the user to an exactly registered redirect URI", async () => {
    const reg = await registerClient(["https://claude.ai/api/mcp/auth_callback"]);
    expect(reg.status).toBe(201);
    const { client_id } = (await reg.json()) as { client_id: string };

    // The registered one starts the sign-in.
    const ok = await authorize(client_id, "https://claude.ai/api/mcp/auth_callback");
    expect(ok.status).toBe(302);
    expect(ok.headers.get("Location")).toMatch(/^\/sign-in\?/);

    // Anything else is refused, and the browser is never sent there.
    for (const other of [
      "https://evil.example/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callback/../../evil",
      "https://claude.ai/api/mcp/auth_callback?x=1",
      "https://claude.ai.evil.example/api/mcp/auth_callback",
    ]) {
      const res = await authorize(client_id, other);
      const location = res.headers.get("Location") ?? "";
      // At most an error page on our own server, never the unregistered URI.
      if (location) expect(new URL(location, BASE).origin).toBe(BASE);
      expect(location).not.toContain("evil");
    }
  });

  it("won't register a plain-http redirect to a public host", async () => {
    const reg = await registerClient(["http://evil.example/callback"]);
    expect(reg.status).toBe(400);
  });
});

describe("Client ID Metadata Documents, end to end", () => {
  const clientId = "https://app.stockroom-test.com/oauth/client.json";
  const doc = {
    client_id: clientId,
    client_name: "CIMD test client",
    redirect_uris: ["https://app.stockroom-test.com/callback"],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };

  it("accepts a client whose document is served directly", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(doc));
    const res = await authorize(clientId, "https://app.stockroom-test.com/callback");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toMatch(/^\/sign-in\?/);
  });

  it("refuses a client whose document URL redirects somewhere else", async () => {
    const other = "https://other.stockroom-test.com/oauth/client.json";
    const network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      return new Response(null, { status: 302, headers: { Location: other } });
    });
    const res = await authorize(other.replace("other.", "redir."), "https://app.stockroom-test.com/callback");
    expect(res.status).not.toBe(302);
    // Only the first URL was ever requested; the redirect was not followed.
    expect(network.mock.calls.every(([url]) => String(url instanceof Request ? url.url : url) !== other)).toBe(true);
  });
});
