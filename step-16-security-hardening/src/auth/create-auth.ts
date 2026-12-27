import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { LOGIN_PAGE, CONSENT_PAGE, COMPANY_PAGE } from "./pages";
import { SCOPES, SIGN_IN_SCOPES } from "./scopes";
import { oneLine } from "../untrusted";

/**
 * Everything Better Auth needs, passed in so this file never imports
 * `cloudflare:workers`. That keeps it loadable by Better Auth's CLI
 * (`npm run auth:generate`), which runs in Node, not in a Worker.
 */
export interface AuthSettings {
  /** The D1 sign-in database (AUTH_DB). Undefined only when the CLI loads us. */
  db: D1Database | undefined;
  /** Public origin of this Worker, e.g. https://learn-mcp-step-16.<you>.workers.dev */
  baseURL: string;
  /** BETTER_AUTH_SECRET: signs cookies, the OAuth query and encrypts keys. */
  secret: string;
}

/** The MCP endpoint is the protected resource; tokens are minted for it alone. */
export const mcpResource = (baseURL: string) => `${baseURL.replace(/\/$/, "")}/mcp`;

/** Roles inside a company. The organization plugin also has "owner"; we never hand it out. */
export type CompanyRole = "admin" | "member";

/** The user's role in one company, or null if they aren't a member of it. */
export async function roleInCompany(
  db: D1Database | undefined,
  userId: string,
  orgId: string,
): Promise<CompanyRole | null> {
  if (!db) return null;
  const row = await db
    .prepare(`SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  return row.role === "admin" ? "admin" : "member";
}

/**
 * A display name, as other people's assistants will read it (list_company_members,
 * and the name of the personal company): one short line of visible text.
 */
const cleanName = <T extends { name?: unknown }>(user: T): { data: T } => ({
  data: typeof user.name === "string" ? { ...user, name: oneLine(user.name, 80) } : user,
});

/**
 * The only company routes a browser may call: the ones our pages use
 * (src/auth/pages.ts). The organization plugin has many more, such as
 * remove-member and list-members, and they would go around the MCP tools'
 * scopes, confirmations, limits and audit log (SECURITY.md, R6). A list of
 * what is allowed, so a route added by an update of the plugin stays closed.
 */
export const BROWSER_COMPANY_ROUTES: ReadonlySet<string> = new Set([
  "/organization/list",
  "/organization/set-active",
  "/organization/get-invitation",
  "/organization/accept-invitation",
  "/organization/reject-invitation",
]);

export function createAuth({ db, baseURL, secret }: AuthSettings) {
  const auth = betterAuth({
    appName: "Stockroom sales (learn-mcp step 16)",
    // Where Better Auth lives on the internet. Issuer, cookies, redirects and
    // the discovery documents are all built from it, so it must be the URL
    // clients actually use (BETTER_AUTH_URL; .dev.vars overrides it locally).
    baseURL,
    // Better Auth's own routes (sign-in, OAuth endpoints, organization API)
    // live under this path. This is also the default; stated so it's visible.
    basePath: "/api/auth",
    secret,
    // Better Auth reads a D1 binding directly (it wraps it in Kysely's SQLite
    // dialect). Only sign-in data lives here; sales data lives in Neon.
    database: db,

    // Email and password sign-in: no extra provider accounts or secrets.
    // Email verification is off because this step has no email sender yet.
    emailAndPassword: {
      enabled: true,
      autoSignIn: true, // signing up also signs you in, so the OAuth flow continues
      minPasswordLength: 10,
    },

    // Rate limits must be shared by every Worker isolate, so they're kept in
    // D1 (a "rateLimit" table) instead of the default in-memory counter,
    // which each isolate would keep separately (and AGENTS.md forbids).
    rateLimit: {
      enabled: true,
      storage: "database",
      // Tighter limits on the two endpoints anyone can call without an
      // account: creating accounts, and registering OAuth clients (DCR).
      customRules: {
        "/sign-up/email": { window: 60, max: 2 },
        "/oauth2/register": { window: 60, max: 10 },
      },
    },

    advanced: {
      ipAddress: {
        // Rate limits are counted per client IP. On Cloudflare the real IP is
        // in CF-Connecting-IP, which Cloudflare sets and a client can't fake.
        // The default, X-Forwarded-For, can be sent by the client itself: with
        // an extra entry Better Auth finds no usable IP and the limit is skipped.
        ipAddressHeaders: ["cf-connecting-ip"],
      },
    },

    // The JWT plugin's own /token route hands out a session JWT; MCP clients
    // must use /oauth2/token instead, so the docs say to switch it off.
    disabledPaths: ["/token"],

    hooks: {
      // ctx.path is the route that matched, however the URL was written. Our
      // own server code (auth.api.createOrganization below) has no request.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.request && ctx.path.startsWith("/organization/") && !BROWSER_COMPANY_ROUTES.has(ctx.path)) {
          throw new APIError("NOT_FOUND");
        }
      }),
    },

    databaseHooks: {
      user: {
        update: { before: async (user) => cleanName(user) },
        create: {
          before: async (user) => cleanName(user),
          // Every user belongs to a company: the first sign-up creates a
          // personal one with the user as its admin.
          after: async (user) => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
              },
            });
          },
        },
      },
    },

    plugins: [
      // Signs our access tokens as JWTs and publishes the public keys at
      // /api/auth/jwks, so /mcp can verify a token without a database call.
      jwt({
        // Don't add a "set-auth-jwt" header to every session response;
        // MCP clients get their JWT from the OAuth token endpoint only.
        disableSettingJwtHeader: true,
      }),

      // Companies (tenants), members and roles.
      organization({
        // The personal company is created for the user by the hook above, so
        // users can't create more companies themselves (yet).
        allowUserToCreateOrganization: false,
        // Whoever a company is created for becomes its admin, not "owner":
        // this bootcamp uses exactly two roles, member and admin.
        creatorRole: "admin",
        // Accepting an invitation (on /accept-invitation) needs a signed-in
        // user whose VERIFIED email matches the invitation. The server sends
        // no email, so this is the only proof that the person signing in
        // owns the invited address (see TENANCY.md).
        requireEmailVerificationOnInvitation: true,
      }),

      // The OAuth 2.1 authorization server for MCP (built on Better Auth's
      // OAuth provider, so we don't add oauthProvider() as well).
      mcp({
        // The protected resource: tokens carry it as their audience, and it's
        // published at /.well-known/oauth-protected-resource for discovery.
        resource: mcpResource(baseURL),
        // Our HTML pages (src/auth/pages.ts) for each step of the sign-in.
        loginPage: LOGIN_PAGE,
        consentPage: CONSENT_PAGE,
        // Scopes clients may ask for. offline_access gives Claude and ChatGPT
        // a refresh token so users don't sign in again every hour.
        // The rest are what the app may do on /mcp (src/auth/scopes.ts).
        scopes: [...SIGN_IN_SCOPES, ...SCOPES],
        // Only the grants MCP clients use. No client_credentials: every token
        // here acts for a signed-in person, never for a machine on its own.
        grantTypes: ["authorization_code", "refresh_token"],
        // Access tokens are short-lived; the refresh token renews them.
        accessTokenExpiresIn: 60 * 60, // 1 hour
        refreshTokenExpiresIn: 60 * 60 * 24 * 30, // 30 days

        // Dynamic Client Registration: the 2026-07-28 spec prefers CIMD and
        // keeps DCR only as a fallback, and Claude falls back to it when it
        // can't use CIMD. Registration is open (no login needed), because
        // that's how MCP clients use it.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Native clients (Claude Code, Cursor) register loopback redirects
        // without saying they're native; "infer" accepts those safely.
        clientRegistrationDefaultApplicationType: "infer",

        // After sign-in, before consent: pick which company this connection
        // is for. Shown on every new authorization, so the choice is explicit.
        postLogin: {
          page: COMPANY_PAGE,
          shouldRedirect: async ({ user, session, isContinuation }) => {
            if (!isContinuation) return true;
            // Coming back from the picker: only continue if the company they
            // set as active is one they really belong to.
            const orgId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            return !orgId || !(await roleInCompany(db, user.id, orgId));
          },
          // The chosen company is stored with the user's consent (as its
          // reference ID), so consent is per client, per user, per company.
          consentReferenceId: async ({ user, session }) => {
            const orgId = (session as { activeOrganizationId?: string | null }).activeOrganizationId;
            if (!orgId || !(await roleInCompany(db, user.id, orgId))) {
              throw new Error("No company chosen for this connection");
            }
            return orgId;
          },
        },

        // Put the chosen company in the access token as org_id. It comes from
        // the consent's reference ID, which only the server sets, so a client
        // can't pick a different company. The role is NOT put in the token:
        // /mcp looks it up in D1 on every request, so a demotion takes effect
        // at once (prompt 5).
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),

      // Client ID Metadata Documents: a client's ID is an HTTPS URL to its own
      // description, which we fetch with our Workers fetcher. Installing this
      // makes discovery advertise client_id_metadata_document_supported and
      // the "none" token auth method, which is what Claude checks for.
      cimd({
        fetchClientMetadataResource,
        // Apply the rules MCP 2026-07-28 pins (client_name and redirect_uris required).
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
