import type { AuthInfo } from "@modelcontextprotocol/server";
import type { TenantContext } from "../tenant";

/** The claims we read from a token that requireMcpAuth has already verified. */
export interface TokenClaims {
  sub?: unknown;
  org_id?: unknown;
  aud?: unknown;
  exp?: unknown;
  azp?: unknown;
  scope?: unknown;
}

/**
 * Two checks requireMcpAuth leaves open. It refuses an expired token, but not
 * one with no expiry at all; and it wants our /mcp URL among the audiences,
 * but doesn't mind others beside it. Such a token would also be good at
 * another service, which could then use it here.
 *
 * Returns what is wrong, or null. The one other audience we allow is our own
 * userinfo endpoint, which Better Auth adds when an app asks for `openid`.
 */
export function tokenProblem(claims: TokenClaims, resource: string, authBase: string): string | null {
  if (typeof claims.exp !== "number") return "This token has no expiry. Sign in again.";
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  const ours = new Set<unknown>([resource, `${authBase}/oauth2/userinfo`]);
  if (!audiences.includes(resource) || !audiences.every((a) => ours.has(a))) return "This token was not made for this server only. Sign in again.";
  return null;
}

/**
 * What the MCP server learns about the caller: who, and with which scopes.
 * NOT the token. The SDK's type wants a `token`, and no code of ours needs
 * one, so it stays empty: what a tool never has, it can't pass on.
 */
export function authInfoFor(claims: TokenClaims, resource: string, tenant: TenantContext): AuthInfo {
  return {
    token: "",
    clientId: String(claims.azp ?? ""),
    scopes: typeof claims.scope === "string" ? claims.scope.split(/\s+/).filter(Boolean) : [],
    expiresAt: claims.exp as number,
    resource: new URL(resource),
    extra: { tenant },
  };
}

/** The same request without its credentials: a tool can read the request's headers through the SDK. */
export function withoutCredentials(request: Request): Request {
  const headers = new Headers(request.headers);
  for (const name of ["Authorization", "DPoP", "Cookie"]) headers.delete(name);
  return new Request(request, { headers });
}
