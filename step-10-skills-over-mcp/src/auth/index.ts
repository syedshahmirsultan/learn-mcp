import { env } from "cloudflare:workers";
import { createAuth, type Auth } from "./create-auth";

export { mcpResource, roleInCompany, type CompanyRole } from "./create-auth";

let auth: Auth | undefined;

/**
 * The Better Auth instance for this Worker isolate, built on first use.
 *
 * It holds configuration only (no user data), so reusing it across requests
 * is safe; every user, session and token lives in D1.
 */
export function getAuth(): Auth {
  // Fail closed: without a strong secret, cookies, the signed OAuth query and
  // the encrypted signing keys would all be weak. Set it with
  // `npx cf workers secrets update BETTER_AUTH_SECRET` (production, run by you) or in .dev.vars.
  const secret = env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET is missing or shorter than 32 characters");
  }
  auth ??= createAuth({
    db: env.AUTH_DB,
    baseURL: env.BETTER_AUTH_URL,
    secret,
  });
  return auth;
}
