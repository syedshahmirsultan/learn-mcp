import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { createServer } from "./server";
import { getAuth, mcpResource, roleInCompany } from "./auth";
import { callerFromAuthInfo, type Caller } from "./auth/caller";
import { servePage } from "./auth/pages";

/**
 * Created ONCE, when the Worker starts. We pass a factory, not a server:
 * the handler calls it for every request it answers, so no request ever
 * shares an McpServer (or its state) with another.
 *
 * The factory gets the request's verified AuthInfo (passed in below as
 * `authInfo`), so each per-request server is built for exactly one caller.
 *
 * The handler also owns the notify controls. When a tool changes the notes,
 * it calls onNotesChanged, which publishes notifications/resources/list_changed
 * to every subscriptions/listen stream that is open on THIS handler, in THIS
 * Worker isolate, and asked for resourcesListChanged. Other isolates, and
 * clients with no open stream, never hear it; they see the change the next
 * time they call resources/list.
 */
const mcpHandler = createMcpHandler(
  ({ authInfo }) =>
    createServer(callerFromAuthInfo(authInfo), {
      onNotesChanged: () => mcpHandler.notify.resourcesChanged(),
    }),
  { route: "/mcp" },
);

/** A JSON-RPC error body with an HTTP status, for requests we refuse before MCP runs. */
function refuse(status: number, message: string, wwwAuthenticate?: string): Response {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (wwwAuthenticate) headers.set("WWW-Authenticate", wwwAuthenticate);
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
 */
let protectedMcp: ((request: Request) => Promise<Response>) | undefined;
function getProtectedMcp(env: Env) {
  protectedMcp ??= requireMcpAuth(
    getAuth(),
    async (request, claims) => {
      const userId = claims.sub;
      const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
      // Every token we issue names a company. One without it wasn't made by
      // our connect flow, so make the client sign in again.
      if (!userId || !orgId) {
        return refuse(401, "This token has no company. Reconnect to choose one.", 'Bearer error="invalid_token"');
      }

      // The role comes from the membership table now, never from the token,
      // so a user removed from the company loses access on the next request.
      const role = await roleInCompany(env.AUTH_DB, userId, orgId);
      if (!role) {
        return refuse(403, "You are no longer a member of the company this connection is for. Reconnect and choose another company.");
      }

      const caller: Caller = { userId, orgId, role };
      return mcpHandler.fetch(request, {
        authInfo: {
          token: request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "",
          clientId: String(claims.azp ?? claims.client_id ?? ""),
          scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
          expiresAt: claims.exp,
          resource: new URL(mcpResource(env.BETTER_AUTH_URL)),
          extra: { caller },
        },
      });
    },
    { resource: mcpResource(env.BETTER_AUTH_URL) },
  );
  return protectedMcp;
}

export default {
  // Cloudflare's docs say not to export the handler itself as the default
  // export, so we wrap it in an ordinary fetch handler.
  async fetch(request, env, ctx) {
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

    // The sign-in, company and consent pages.
    const page = servePage(request);
    if (page) return page;

    // The MCP server, signed-in callers only.
    if (pathname === "/mcp") return getProtectedMcp(env)(request);

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
