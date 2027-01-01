import type { CompanyRole } from "../auth/roles";
import type { PlanName } from "../billing/plans";

/**
 * The tenant context: who is calling and for which company, resolved ONCE per
 * /mcp request by resolveTenant (./resolve.ts) and handed to every tool handler. Nothing in it comes from tool arguments.
 *
 * - orgId:     the token's org_id. The user picks the company when they
 *              connect, and a token speaks for that one company all its life.
 * - userId:    the token's sub.
 * - role:      read from the membership table on THIS request, so a demotion
 *              counts on the very next call. Membership decides which
 *              company's data a call may touch; the role decides what the
 *              call may do there.
 * - tier:      "shared" (shared tables with row-level security) or
 *              "dedicated" (the company's own Neon database).
 * - placement: the tier plus, for a dedicated company, its database binding.
 *              Only the tenant router reads it.
 * - plan:      what the company pays for, read from Neon on THIS
 *              request, so a payment or a cancellation counts on the next call.
 * - requestId: one ID per request, for the logs and the audit log.
 * - clientId:  the app the token was made for, for the audit log only. The
 *              app chose or was given this ID when it registered, so it says
 *              which connection made a call, not that the app is trustworthy.
 */
export type Tier = "shared" | "dedicated";

/**
 * Where the company's data lives: the shared tables, or its own database
 * behind the named Hyperdrive binding. Read from the tenants table once per
 * request (src/db/tenant.ts) and used only by the tenant router
 * (src/db/router.ts): tools never look at it.
 */
export type Placement = { readonly tier: "shared" } | { readonly tier: "dedicated"; readonly binding: string };

export interface TenantContext {
  readonly orgId: string;
  readonly userId: string;
  readonly role: CompanyRole;
  readonly tier: Tier;
  readonly placement: Placement;
  readonly plan: PlanName;
  readonly requestId: string;
  readonly clientId?: string;
}

// IDs and key parts may not contain ":" (the separator), so one part can
// never pretend to be two: tenantKey(ctx, "a:org:other") is refused, not
// turned into a key that looks like another company's.
const PART = /^[A-Za-z0-9_.\-]+$/;

function checkPart(part: string, what: string): string {
  if (!PART.test(part)) throw new Error(`${what} must be letters, digits, "_", "." or "-" (got ${JSON.stringify(part)})`);
  return part;
}

/**
 * A name that belongs to the whole company, such as its Durable Object:
 *   tenantKey(ctx, "usage")  -> "org:<orgId>:usage"
 * The company always comes first and always from ctx, so one company's name
 * can't collide with another's.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company");
  return ["org", checkPart(ctx.orgId, "orgId"), ...parts.map((p) => checkPart(p, "key part"))].join(":");
}

/**
 * The Durable Object name for this user in this company:
 *   "org:<orgId>:user:<userId>"
 * Built only from the verified context, never from tool input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${checkPart(ctx.orgId, "orgId")}:user:${checkPart(ctx.userId, "userId")}`;
}

/** The 403-style refusal a tool returns when the caller's role can't do something. */
export function requiresRole(ctx: TenantContext, role: CompanyRole): string | null {
  if (role === "staff" || ctx.role === "manager") return null;
  return `403 Forbidden: only managers of the company can do this, and your role in this company is ${ctx.role}. Ask a manager of your company.`;
}
