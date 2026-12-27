import { bearerAuthChallengeResponse, getOAuthProtectedResourceMetadataUrl, OAuthError, OAuthErrorCode, requireScopes } from "@modelcontextprotocol/server";
import type { AuthInfo, McpServer, ScopeChallenge, ScopeChallengeHandler } from "@modelcontextprotocol/server";
import { SCOPES, type Scope } from "./scopes";

/**
 * The scope check, for tools and for every other method that needs one.
 *
 * requireScopes (MCP SDK v2) compares the scopes in the verified token with
 * the ones we name. When one is missing, the SDK answers HTTP 403 with
 *   WWW-Authenticate: Bearer error="insufficient_scope", scope="..."
 * before the tool runs, and the app can ask the user for more.
 *
 * What it does NOT check:
 * - the token itself (signature, issuer, audience, expiry): src/index.ts;
 * - who the person is in the company: requiresRole, with the role read from
 *   the database on this request;
 * - any method but tools/call, resources/read and prompts/get: methodScopeProblem below;
 * - a tool that names no scope. It would be open, so test/scopes.test.ts
 *   calls every tool without its scope.
 */

/** Spread into a tool's config: `...needsScope("sales:read")`. */
export function needsScope(scope: Scope): { scopeChallenge: ScopeChallengeHandler } {
  const check = requireScopes(scope);
  const scopeChallenge: ScopeChallengeHandler = async (context) => {
    const missing = await check(context);
    return missing && challengeFor(scope, context.authInfo);
  };
  scopeOfCheck.set(scopeChallenge, scope);
  return { scopeChallenge };
}

const scopeOfCheck = new WeakMap<object, Scope>();

type ToolConfig = { scopeChallenge?: object; _meta?: Record<string, unknown> };

/**
 * Also says in the tool list which scope each tool needs, so an app can ask
 * for it before a call fails. The MCP spec has no field for that. ChatGPT
 * reads _meta.securitySchemes, and other apps ignore it. It is only a hint:
 * the 403 above, which is standard MCP, stays the check for every app.
 *
 * Call it after auditTools, which replaces scopeChallenge with its own.
 */
export function announceScopes(server: McpServer): void {
  const register = server.registerTool.bind(server) as unknown as (name: string, config: ToolConfig, handler: unknown) => unknown;
  const announcing = (name: string, config: ToolConfig, handler: unknown) => {
    const scope = config.scopeChallenge && scopeOfCheck.get(config.scopeChallenge);
    return register(name, scope ? { ...config, _meta: { ...config._meta, securitySchemes: [{ type: "oauth2", scopes: [scope] }] } } : config, handler);
  };
  server.registerTool = announcing as unknown as typeof server.registerTool;
}

function challengeFor(scope: Scope, authInfo: AuthInfo | undefined): ScopeChallenge {
  // Name what the app already has too. An app asks for exactly the scopes in
  // the challenge, so naming only the new one could cost it the old ones.
  const wanted = SCOPES.filter((s) => s === scope || authInfo?.scopes.includes(s));
  return {
    scopes: wanted as [Scope, ...Scope[]],
    errorDescription: `This app has not been given the permission ${scope}. Reconnect it and allow that permission to do this.`,
  };
}

/** Methods the SDK runs no scope check for. Lists of what the server offers stay open: they hold no company data. */
const METHOD_SCOPES: Readonly<Record<string, Scope>> = {
  "tasks/get": "sales:read",
  "tasks/update": "sales:write",
  "tasks/cancel": "sales:write",
  "events/poll": "sales:read",
  "events/subscribe": "events:subscribe",
  "events/unsubscribe": "events:subscribe",
  // A company's own playbook is served as a skill.
  "skills/list": "sales:read",
  "skills/get": "sales:read",
};

function scopeOfMethod(message: unknown): Scope | undefined {
  const { method, params } = (message ?? {}) as { method?: unknown; params?: { uri?: unknown } };
  if (typeof method !== "string") return undefined;
  // Everything readable is company data, except the widgets' HTML.
  if (method === "resources/read") return String(params?.uri).startsWith("ui://") ? undefined : "sales:read";
  return Object.hasOwn(METHOD_SCOPES, method) ? METHOD_SCOPES[method] : undefined;
}

/**
 * The same 403 for the methods above. It reads the method from the body, not
 * from the Mcp-Method header: an older client sends no such header, so a
 * missing one proves nothing. Returns null when the request may go on.
 */
export async function methodScopeProblem(request: Request, authInfo: AuthInfo): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return null; // not JSON: the SDK refuses it
  }
  // Older protocol versions allow several messages in one request.
  for (const message of Array.isArray(body) ? body : [body]) {
    const scope = scopeOfMethod(message);
    if (!scope || authInfo.scopes.includes(scope)) continue;
    const { scopes, errorDescription } = challengeFor(scope, authInfo);
    return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InsufficientScope, errorDescription!), {
      requiredScopes: [...scopes],
      resourceMetadataUrl: authInfo.resource && getOAuthProtectedResourceMetadataUrl(authInfo.resource),
    });
  }
  return null;
}
