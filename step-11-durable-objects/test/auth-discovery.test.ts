import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The discovery documents Claude and ChatGPT read before they sign a user in.
// Tests run with BETTER_AUTH_URL from .dev.vars (http://localhost:8787).

const get = (path: string) => exports.default.fetch(`http://localhost:8787${path}`);

describe("OAuth discovery", () => {
  it("publishes protected resource metadata for /mcp", async () => {
    for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
      const res = await get(path);
      expect(res.status).toBe(200);
      const doc = (await res.json()) as { resource: string; authorization_servers: string[] };
      expect(doc.resource).toBe("http://localhost:8787/mcp");
      expect(doc.authorization_servers).toEqual(["http://localhost:8787/api/auth"]);
    }
  });

  it("advertises CIMD the way Claude checks for it, with DCR as the fallback", async () => {
    const res = await get("/.well-known/oauth-authorization-server/api/auth");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as Record<string, unknown>;
    expect(doc.issuer).toBe("http://localhost:8787/api/auth");
    // Claude uses CIMD only when both of these are present.
    expect(doc.client_id_metadata_document_supported).toBe(true);
    expect(doc.token_endpoint_auth_methods_supported).toContain("none");
    // DCR stays available for clients that can't use CIMD.
    expect(doc.registration_endpoint).toBe("http://localhost:8787/api/auth/oauth2/register");
    expect(doc.code_challenge_methods_supported).toEqual(["S256"]);
    expect(doc.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });

  it("serves the sign-in, company and consent pages, never framed", async () => {
    for (const path of ["/sign-in", "/select-company", "/consent"]) {
      const res = await get(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-frame-options")).toBe("DENY");
    }
  });
});
