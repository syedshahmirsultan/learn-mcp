/**
 * Signs a TEST USER in without a browser and returns an access token that
 * allows inventory:read only. CI needs one for every eval run, because a token
 * lasts an hour. It takes the same steps as a person in Claude: register,
 * sign in, choose the company, allow, and swap the code for a token.
 *
 * Only for a test user of staging, who belongs to one demo company. The
 * password comes from the caller, and nothing secret is ever printed.
 */
import { createHash, randomBytes } from "node:crypto";

// Nothing listens here: we read the code from the answer instead of following it.
const REDIRECT = "http://127.0.0.1:8765/callback";

export async function signInAsTestUser(origin: string, user: { email: string; password: string }): Promise<string> {
  const cookies = new Map<string, string>();
  const send = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${origin}/api/auth${path}`, {
      ...init,
      redirect: "manual",
      headers: { Origin: origin, Accept: "application/json", Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "), ...init.headers },
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      if (name) cookies.set(name, value!);
    }
    // The step's name and the status only: a body or an address could hold a code.
    if (res.status >= 400) throw new Error(`Test sign-in: ${path.split("?")[0]} answered HTTP ${res.status}.`);
    return res;
  };
  const post = async <T>(path: string, body: object) =>
    (await (await send(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as T;

  const { client_id } = await post<{ client_id: string }>("/oauth2/register", {
    client_name: "Stockroom evals (CI)",
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    scope: "inventory:read",
  });
  await post("/sign-in/email", user);
  const companies = (await (await send("/organization/list")).json()) as { id: string }[];
  if (companies.length !== 1) throw new Error(`Test sign-in: the test user belongs to ${companies.length} companies, and must belong to exactly one.`);

  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: REDIRECT,
    scope: "inventory:read",
    resource: `${origin}/mcp`,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  // A browser is redirected here; a script gets the same address as JSON.
  const start = (await (await send(`/oauth2/authorize?${query}`)).json()) as { url?: string };
  const picker = pageOf(start.url, "/select-company");
  await post("/organization/set-active", { organizationId: companies[0]!.id });
  const next = await post<{ url?: string }>("/oauth2/continue", { postLogin: true, oauth_query: picker.search.slice(1) });
  const consent = pageOf(next.url, "/consent");
  const allowed = await post<{ url?: string }>("/oauth2/consent", { accept: true, oauth_query: consent.search.slice(1) });
  const answer = pageOf(allowed.url, "/callback").searchParams;
  if (answer.get("state") !== state || !answer.get("code")) throw new Error("Test sign-in: the last step gave no code.");

  const res = await send("/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code: answer.get("code")!, redirect_uri: REDIRECT, client_id, code_verifier: verifier, resource: `${origin}/mcp` }),
  });
  return ((await res.json()) as { access_token: string }).access_token;

  /** The page a step leads to. Any other page means that the sign-in changed. */
  function pageOf(address: string | null | undefined, path: string): URL {
    const url = new URL(address ?? "/", origin);
    if (url.pathname !== path) throw new Error(`Test sign-in: expected ${path}, and got ${url.pathname}.`);
    return url;
  }
}
