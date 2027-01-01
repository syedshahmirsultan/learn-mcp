import { env } from "cloudflare:workers";
import { tenantKey, tenantObjectName, type TenantContext } from "../tenant";
import type { CompanyUsage } from "./company-usage";
import type { UserState } from "./user-state";

/**
 * The signed-in user's own UserState object in the company they connected
 * for: "org:<orgId>:user:<userId>". This file is the ONLY place that opens a Durable Object.
 *
 * It takes the tenant context, never a name or an ID. A Durable Object has no
 * row-level security behind it: whoever names an object can read and change
 * everything in it, so the name IS the access check. ctx comes from the
 * verified token, with membership re-checked on this request. If any part of
 * the name came from tool input, a user (or text that talked the model into
 * it) could ask for "user: ben" and use up Ben's
 * limits or his confirmations.
 *
 * The company is in the name too, because one person can belong to several
 * companies: their user ID alone would share one limit between them.
 */
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  // cloudflare.config.ts binds the class by name, which carries no type, so
  // the class is named here.
  const objects = env.USER_STATE as unknown as DurableObjectNamespace<UserState>;
  return objects.getByName(tenantObjectName(ctx));
}

/**
 * The company's own CompanyUsage object: "org:<orgId>:usage". It counts what
 * all its members use together, each month. The same rule: the company comes
 * from the verified context, so nobody can use up another company's plan.
 */
export function companyUsage(ctx: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyUsage> {
  const objects = env.COMPANY_USAGE as unknown as DurableObjectNamespace<CompanyUsage>;
  return objects.getByName(tenantKey(ctx, "usage"));
}
