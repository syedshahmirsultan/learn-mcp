import type { CompanyRole } from "../auth/create-auth";
import type { PlanName } from "../billing/plans";

/**
 * The tenant context: who is calling and for which company, resolved ONCE per
 * /mcp request by resolveTenant (./resolve.ts) and handed to every tool,
 * resource and prompt handler. Nothing in it comes from tool arguments.
 *
 * - orgId:     the token's org_id. The user picks the company when they
 *              connect, and a token speaks for that one company all its life.
 * - userId:    the token's sub.
 * - role:      read from the membership table on THIS request, so a demotion
 *              counts on the very next call. Membership decides which
 *              company's data a call may touch; the role decides what the
 *              call may do there.
 * - tier:      "shared" (shared tables with row-level security) or
 *              "dedicated" (the company's own Neon database). See TENANCY.md.
 * - placement: the tier plus, for a dedicated company, its database binding.
 *              Only the tenant router reads it.
 * - plan:      what the company pays for (step 20), read from Neon on THIS
 *              request, so a payment or a cancellation counts on the next call.
 * - requestId: one ID per request, for logs and background work.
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

/**
 * What every queue message, Workflow run, task and event carries (steps 12
 * to 15). The handler re-checks membership and role from these IDs before it
 * touches data: never the role captured when the work began.
 */
export interface TenantEnvelope {
  readonly orgId: string;
  readonly userId: string;
  readonly requestId: string;
}

export function tenantEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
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
 * A KV key (or cache key, or log field) for this company:
 *   tenantKey(ctx, "settings")        -> "org:<orgId>:settings"
 *   tenantKey(ctx, "report", "2026")  -> "org:<orgId>:report:2026"
 * The company always comes first and always from ctx, so one company's key
 * can't collide with another's.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company");
  return ["org", checkPart(ctx.orgId, "orgId"), ...parts.map((p) => checkPart(p, "key part"))].join(":");
}

/**
 * The Durable Object name for this user in this company (step 11):
 *   "org:<orgId>:user:<userId>"
 * Built only from the verified context, never from tool input.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">): string {
  return `org:${checkPart(ctx.orgId, "orgId")}:user:${checkPart(ctx.userId, "userId")}`;
}

/** The 403-style refusal a tool returns when the caller's role can't do something. */
export function requiresRole(ctx: TenantContext, role: CompanyRole): string | null {
  if (role === "member" || ctx.role === "admin") return null;
  return `403 Forbidden: only company admins can do this, and your role in this company is ${ctx.role}. Ask an admin of your company.`;
}
