/**
 * The scopes: what a connected app may be allowed to do. This is the one list
 * of them. The sign-in server offers them (create-auth.ts), the consent page
 * explains them (pages.ts), and every tool names the one it needs
 * (require-scope.ts).
 *
 * A scope limits the APP; the role limits the PERSON. An admin can connect a
 * reporting app with sales:read only, and a member who allows company:admin
 * still can't use an admin tool. Both checks must pass.
 *
 * No scope includes another: a token has exactly what the user allowed.
 */
export const SCOPE_TEXT = {
  "sales:read": "See your company's sales, orders, products, policies, settings and reports",
  "sales:write": "Create orders, change your draft order, and start or stop sales reports",
  "events:subscribe": "Send news of new orders and reached sales targets to a web address the app chooses",
  "company:admin":
    "Manage the company, if you are an admin: see, invite and remove people, change settings, the playbook and policies, import orders, approve reports, and open the page to pay for a bigger plan",
} as const;

export type Scope = keyof typeof SCOPE_TEXT;

export const SCOPES = Object.keys(SCOPE_TEXT) as Scope[];

/**
 * What a new connection is asked for: the least that is useful. An app that
 * needs more gets a 403 naming the missing scope, and asks the user then.
 */
export const FIRST_SCOPE: Scope = "sales:read";

/** Scopes about the sign-in itself. They open nothing on /mcp. */
export const SIGN_IN_SCOPE_TEXT = {
  openid: "Know which Stockroom account you are signed in with",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it, without asking you to sign in every hour",
} as const;

export const SIGN_IN_SCOPES = Object.keys(SIGN_IN_SCOPE_TEXT);
