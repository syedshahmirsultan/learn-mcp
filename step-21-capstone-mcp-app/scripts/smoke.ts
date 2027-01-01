/**
 * npm run smoke -- staging|production
 *
 * Is the deployed server up, and is it the right one? It signs in as nobody and
 * reads only what anyone may read. CI runs it right after the staging deploy.
 */
import { deployedEnvironment } from "../environments.ts";

const { url } = deployedEnvironment(process.argv[2]);
const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${what}`);
  if (!ok) problems.push(what);
};

const mcp = await fetch(`${url}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
check(mcp.status === 401, `/mcp refuses a call without a sign-in (HTTP ${mcp.status})`);
check((mcp.headers.get("WWW-Authenticate") ?? "").includes(`${url}/.well-known/oauth-protected-resource/mcp`), "the refusal says where to sign in, on this environment's own address");

const resource = (await (await fetch(`${url}/.well-known/oauth-protected-resource/mcp`)).json().catch(() => ({}))) as { resource?: string; authorization_servers?: string[] };
check(resource.resource === `${url}/mcp`, "tokens are made for this address only");
const issuer = resource.authorization_servers?.[0] ?? "";
check(issuer.startsWith(`${url}/`) || issuer === url, "the sign-in server is this environment's own");

// Reads the signing keys, so it also proves that D1 and the auth secret are there.
const keys = await fetch(`${url}/api/auth/jwks`);
check(keys.status === 200, `the sign-in database answers (HTTP ${keys.status})`);
if (problems.length) process.exit(1);

export {};
