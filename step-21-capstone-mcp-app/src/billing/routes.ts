import { z } from "zod";
import { getAuth } from "../auth";
import { forCatalog } from "../db/tenant";
import { describeError } from "../redact";
import { userState } from "../state";
import { requiresRole, resolveTenant, type TenantContext } from "../tenant";
import { BillingRefused, companyName, openPortal, startCheckout } from "./checkout";
import { PAID_PLANS } from "./plans";
import { readPlan } from "./store";
import { BillingNotSetUp } from "./stripe";

/**
 * What the /plans page (src/auth/pages.ts) calls, in a signed-in browser:
 *
 *   GET  /api/billing/plan       the company's plan, for any member
 *   POST /api/billing/checkout   a link to pay for a plan, for a manager
 *   POST /api/billing/portal     a link to manage the payment, for a manager
 *
 * The company is the one chosen in the browser's own session. Membership and
 * role are read again on every call, as for /mcp. The only input is the plan.
 */
export async function handleBilling(request: Request, env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_URL">): Promise<Response> {
  const route = `${request.method} ${new URL(request.url).pathname.slice("/api/billing/".length)}`;
  if (!["GET plan", "POST checkout", "POST portal"].includes(route)) return json(404, { message: "Not Found" });
  const base = new URL(env.BETTER_AUTH_URL).origin;
  // Another site could make the browser send this with its cookie. Its Origin gives it away.
  if (request.method === "POST" && request.headers.get("Origin") !== base) return json(403, { message: "This request didn't come from our own page." });

  const signedIn = await getAuth().api.getSession({ headers: request.headers });
  if (!signedIn) return json(401, { message: "Sign in first." });
  const orgId = (signedIn.session as { activeOrganizationId?: string | null }).activeOrganizationId;
  if (!orgId) return json(409, { message: "Choose a company first." });
  const resolved = await resolveTenant(env.AUTH_DB, { sub: signedIn.user.id, org_id: orgId });
  if ("refusal" in resolved) return json(resolved.refusal.status, { message: resolved.refusal.status === 403 ? "You are not a member of this company any more." : "Your company's data is unavailable right now. Try again shortly." });
  const { ctx } = resolved;

  try {
    if (route === "GET plan") return json(200, await planForPage(ctx));

    const forbidden = requiresRole(ctx, "manager");
    if (forbidden) return json(403, { message: "Only a manager of your company can change its plan." });
    const limit = await userState(ctx).takeWriteCall();
    if (!limit.allowed) return json(429, { message: `Too many tries. Wait ${limit.retryAfterSeconds} seconds.` });

    if (route === "POST portal") return json(200, { url: await openPortal(ctx, base) });
    const input = z.strictObject({ plan: z.enum(PAID_PLANS) }).safeParse(await request.json().catch(() => null));
    if (!input.success) return json(400, { message: "Choose the plan pro or team." });
    return json(200, { url: await startCheckout(ctx, input.data.plan, base, await companyName(env.AUTH_DB, ctx)) });
  } catch (err) {
    if (err instanceof BillingRefused) return json(409, { message: err.message });
    console.error("billing request failed", { route, orgId: ctx.orgId, requestId: ctx.requestId, error: describeError(err) });
    return json(503, { message: err instanceof BillingNotSetUp ? "Payment isn't set up on this server yet." : "That didn't work, and nothing was paid. Try again shortly." });
  }
}

const json = (status: number, body: object) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function planForPage(ctx: TenantContext) {
  const { plan, status, customerId, periodEnd, cancelsAt } = await forCatalog(ctx, (db) => readPlan(db, ctx.orgId), { readOnly: true });
  // companyId lets the page notice that the company was changed in another tab.
  return { companyId: ctx.orgId, role: ctx.role, plan, status, periodEnd, cancelsAt, canManage: customerId !== null };
}
