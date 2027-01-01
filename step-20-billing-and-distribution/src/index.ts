import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server";
import { getAuth, mcpResource } from "./auth";
import { resolveTenant, tenantFromAuthInfo } from "./tenant";
import { servePage } from "./auth/pages";
import { authInfoFor, tokenProblem, withoutCredentials } from "./auth/access-token";
import { methodScopeProblem } from "./auth/require-scope";
import { FIRST_SCOPE } from "./auth/scopes";
import { callLimitProblem } from "./call-limit";
import { WEBHOOK_PATH } from "./billing/plans";
import { handleBilling } from "./billing/routes";
import { handleStripeWebhook } from "./billing/webhook";
import { eventHeaderProblem } from "./events";
import { consumeDeadEvents, consumeEvents } from "./events/consumer";
import { consumeDeadOrderImports, consumeOrderImports } from "./imports/consumer";

// The runtime creates Durable Objects from the Worker's entry module, so the
// class must be exported here (cloudflare.config.ts, exports).
export { UserState } from "./state/user-state";
export { CompanyEvents } from "./state/company-events";
export { CompanyUsage } from "./state/company-usage";
// The same for the Workflow class (cloudflare.config.ts, exports).
export { SalesReportWorkflow } from "./reports/workflow";

/**
 * Created ONCE, when the Worker starts. We pass a factory, not a server:
 * the handler calls it for every request it answers, so no request ever
 * shares an McpServer (or its state) with another.
 *
 * The factory gets the request's verified AuthInfo (passed in below as
 * `authInfo`), so each per-request server is built for exactly one caller.
 */
const mcpHandler = createMcpHandler(({ authInfo }) => createServer(tenantFromAuthInfo(authInfo)), { route: "/mcp" });

/** A JSON-RPC error body with an HTTP status, for requests we refuse before MCP runs. */
function refuse(status: number, message: string, resource: string): Response {
  const headers = new Headers({ "Content-Type": "application/json" });
  // A 401 means "sign in again", so it says where. A 403 from here means that
  // signing in again won't help, so it has no challenge.
  if (status === 401) {
    const metadata = getOAuthProtectedResourceMetadataUrl(new URL(resource));
    headers.set("WWW-Authenticate", `Bearer error="invalid_token", error_description="${message}", resource_metadata="${metadata}", scope="${FIRST_SCOPE}"`);
  }
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message } }), {
    status,
    headers,
  });
}

/**
 * /mcp behind sign-in. requireMcpAuth (from @better-auth/mcp):
 * - no token, or a bad one: answers 401 with
 *     WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"
 *   which is what tells Claude and ChatGPT to start the sign-in;
 * - otherwise checks the JWT's signature (our own keys, read in-process, no
 *   HTTP call), issuer, audience (must be this /mcp URL, so a token minted
 *   for anything else is refused) and expiry, then calls us with its claims.
 *
 * Then, in this order: tokenProblem (no expiry, or other audiences too),
 * resolveTenant (company, membership, role), the limit on all calls
 * (src/call-limit.ts), and the scopes. The SDK checks a
 * tool's scope, and methodScopeProblem checks the methods the SDK doesn't.
 * The token itself goes no further than this function.
 */
let protectedMcp: ((request: Request) => Promise<Response>) | undefined;
function getProtectedMcp(env: Env) {
  const resource = mcpResource(env.BETTER_AUTH_URL);
  protectedMcp ??= requireMcpAuth(
    getAuth(),
    async (request, claims) => {
      const problem = tokenProblem(claims, resource, resource.replace(/\/mcp$/, "/api/auth"));
      if (problem) return refuse(401, problem, resource);

      // The tenant module resolves company, user, role and tier ONCE for this
      // request: company and user from the verified token, role from the
      // membership table right now. A token with no company gets 401; a user
      // removed from the company gets 403, even with a valid token.
      const result = await resolveTenant(env.AUTH_DB, claims);
      if ("refusal" in result) {
        const { status, message } = result.refusal;
        return refuse(status, message, resource);
      }
      const authInfo = authInfoFor(claims, resource, result.ctx);
      const limitProblem = await callLimitProblem(request, result.ctx);
      if (limitProblem) return limitProblem;
      const scopeProblem = await methodScopeProblem(request, authInfo);
      if (scopeProblem) return scopeProblem;
      const headerProblem = await eventHeaderProblem(request);
      if (headerProblem) return headerProblem;
      return mcpHandler.fetch(withoutCredentials(request), { authInfo });
    },
    // challengeScopes: a client with no token yet is told to ask for this first.
    { resource, challengeScopes: [FIRST_SCOPE] },
  );
  return protectedMcp;
}

export default {
  // Cloudflare's docs say not to export the handler itself as the default
  // export, so we wrap it in an ordinary fetch handler.
  // Typed by hand (not only by `satisfies`): cloudflare.config.ts imports this
  // module to type the Worker, and Env comes from that config, so letting
  // TypeScript infer these types from Env would go round in a circle.
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);

    // Better Auth: sign-in, the OAuth endpoints (/api/auth/oauth2/*), the
    // signing keys (/api/auth/jwks) and the discovery documents clients
    // look for at the root:
    //   /.well-known/oauth-protected-resource[/mcp]   (which auth server guards /mcp)
    //   /.well-known/oauth-authorization-server/api/auth
    //   /api/auth/.well-known/openid-configuration
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return getAuth().handler(request);
    }

    // Stripe's messages. Nobody is signed in: Stripe's signature is the check.
    if (pathname === WEBHOOK_PATH) return handleStripeWebhook(request);

    // What the /plans page calls, with the browser's own sign-in.
    if (pathname.startsWith("/api/billing/")) return handleBilling(request, env);

    // The sign-in, company, consent and plans pages.
    const page = servePage(request);
    if (page) return page;

    // The MCP server, signed-in callers only.
    if (pathname === "/mcp") return getProtectedMcp(env)(request);

    return new Response("Not Found", { status: 404 });
  },

  // Cloudflare calls this with a batch of messages from one of the four queues
  // in cloudflare.config.ts (triggers). There is no request and no token here:
  // each consumer checks who its messages are for.
  async queue(batch: MessageBatch, env: Env): Promise<void> {
    if (batch.queue.endsWith("-order-imports")) await consumeOrderImports(batch, env.AUTH_DB, env.EVENT_DELIVERIES);
    else if (batch.queue.endsWith("-order-imports-dlq")) await consumeDeadOrderImports(batch);
    else if (batch.queue.endsWith("-events")) await consumeEvents(batch, env.AUTH_DB, env.EVENT_DELIVERIES);
    else if (batch.queue.endsWith("-events-dlq")) await consumeDeadEvents(batch);
    else throw new Error(`No consumer for the queue ${batch.queue}`);
  },
} satisfies ExportedHandler<Env>;
