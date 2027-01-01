import type { AuthInfo } from "@modelcontextprotocol/server";
import { describeError } from "../redact";
import { roleInCompany } from "../auth/create-auth";
import { lookUpCompany } from "../db/tenant";
import type { TenantContext } from "./context";

/** Why a request was refused before MCP ran: the HTTP status and a message for the user. */
export interface TenantRefusal {
  status: 401 | 403 | 503;
  message: string;
}

/**
 * Builds the tenant context for one /mcp request, from the VERIFIED token's
 * claims (requireMcpAuth has already checked signature, issuer, audience and
 * expiry) and the membership table. Called once per request, in index.ts.
 *
 * - No company in the token: 401. Our connect flow always puts one there, so
 *   the client must sign in again and pick a company.
 * - No longer a member of that company: 403, even though the token is valid.
 *   This closes book lesson 18.14's gap: we don't wait for the token to expire.
 */
export async function resolveTenant(
  authDb: D1Database,
  claims: { sub?: unknown; org_id?: unknown; azp?: unknown },
  requestId: string = crypto.randomUUID(),
): Promise<{ ctx: TenantContext } | { refusal: TenantRefusal }> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
  if (!userId || !orgId) {
    return { refusal: { status: 401, message: "This token has no company. Reconnect to choose one." } };
  }
  // Membership (D1) and the company's placement and plan (Neon) don't depend on
  // each other, so look both up at once. The read from Neon is scoped to the
  // token's company by row-level security, and is thrown away unless the
  // membership check passes.
  const [role, company] = await Promise.all([
    roleInCompany(authDb, userId, orgId),
    lookUpCompany(orgId).catch((err: Error) => err),
  ]);
  if (!role) {
    return {
      refusal: {
        status: 403,
        message: "You are no longer a member of the company this connection is for. Reconnect and choose another company.",
      },
    };
  }
  // Which database the company's data lives in. Only the tenant router reads
  // placement; tools see the same forTenant either way. If it can't be read,
  // never fall back to the shared tables: say the company is unavailable. The
  // same for the plan: without it there is no limit to check.
  if (company instanceof Error) {
    console.error("tenant placement lookup failed", { orgId, requestId, error: describeError(company) });
    return { refusal: { status: 503, message: "Your company's data is unavailable right now. Try again shortly." } };
  }
  const { placement, plan } = company;
  return {
    ctx: Object.freeze({ orgId, userId, role, tier: placement.tier, placement: Object.freeze(placement), plan, requestId, ...(typeof claims.azp === "string" && { clientId: claims.azp }) }),
  };
}

/** The SDK passes our AuthInfo through untouched; the tenant context rides in `extra`. */
export function tenantFromAuthInfo(authInfo: AuthInfo | undefined): TenantContext {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  // index.ts never calls the MCP handler without a context, so this only
  // fires if that wiring is broken. Fail closed rather than run as nobody.
  if (!ctx) throw new Error("MCP request reached the server without a tenant context");
  return ctx;
}
