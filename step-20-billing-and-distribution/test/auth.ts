import { env } from "cloudflare:workers";
import { getAuth, mcpResource } from "../src/auth";
import { SCOPES } from "../src/auth/scopes";
import type { PlanName } from "../src/billing/plans";
import { setPlan } from "./plans";

/**
 * Test sign-ins. Creates a real user (which also creates their personal
 * company, through the same hook as a real sign-up) and signs an access token
 * with the server's own keys, shaped like the ones /oauth2/token issues.
 *
 * The company gets the largest plan, so that only the tests about plans meet a
 * plan's limits. Pass "free" for a company as a real sign-up leaves it.
 */
export interface TestUser {
  userId: string;
  orgId: string;
  token: string;
}

let counter = 0;

export async function signUpTestUser(name = "Test user", plan: PlanName = "team"): Promise<TestUser> {
  const auth = getAuth();
  const email = `user${Date.now()}-${counter++}@example.com`;
  const { user } = await auth.api.signUpEmail({ body: { name, email, password: "correct-horse-battery" } });
  const member = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ?1")
    .bind(user.id)
    .first<{ organizationId: string }>();
  if (!member) throw new Error("sign-up did not create a personal company");
  if (plan !== "free") await setPlan(member.organizationId, plan);
  const token = await accessTokenFor(user.id, member.organizationId);
  return { userId: user.id, orgId: member.organizationId, token };
}

export async function accessTokenFor(
  userId: string,
  orgId: string | undefined,
  audience: string | string[] = mcpResource(env.BETTER_AUTH_URL),
  exp?: number,
  // Every scope, unless a test is about scopes (or about the issuer).
  { scope = ["openid", "offline_access", ...SCOPES].join(" "), issuer = `${env.BETTER_AUTH_URL}/api/auth` } = {},
) {
  const { token } = await getAuth().api.signJWT({
    body: {
      payload: {
        sub: userId,
        ...(orgId ? { org_id: orgId } : {}),
        aud: audience,
        iss: issuer,
        azp: "test-client",
        scope,
        ...(exp ? { iat: exp - 3600, exp } : {}),
      },
      overrideOptions: { jwt: { expirationTime: "1h" } },
    },
  });
  return token;
}
