/**
 * The scopes: what a connected app may be allowed to do. This is the one list
 * of them. The sign-in server offers them (create-auth.ts), the consent page
 * explains them (pages.ts), and every tool names the one it needs
 * (require-scope.ts).
 *
 * A scope limits the APP; the role limits the PERSON. A manager can connect a
 * reporting app with inventory:read only, and a staff member who allows
 * company:admin still can't use a manager's tool. Both checks must pass.
 *
 * No scope includes another: a token has exactly what the user allowed.
 */
export const SCOPE_TEXT = {
  "inventory:read": "See your company's stock, products, suppliers, purchase orders, settings and plan",
  "inventory:write": "Record stock that came in, went out or was counted, and write draft purchase orders",
  "purchasing:manage": "Place and cancel purchase orders, and change products and suppliers, if you are a manager",
  "company:admin":
    "Manage the company, if you are a manager: see, invite and remove people, change settings, and open the page to pay for a bigger plan",
} as const;

export type Scope = keyof typeof SCOPE_TEXT;

export const SCOPES = Object.keys(SCOPE_TEXT) as Scope[];

/**
 * What a new connection is asked for: the least that is useful. An app that
 * needs more gets a 403 naming the missing scope, and asks the user then.
 */
export const FIRST_SCOPE: Scope = "inventory:read";

/** Scopes about the sign-in itself. They open nothing on /mcp. */
export const SIGN_IN_SCOPE_TEXT = {
  openid: "Know which Stockroom account you are signed in with",
  profile: "See your name",
  email: "See your email address",
  offline_access: "Stay connected until you disconnect it, without asking you to sign in every hour",
} as const;

export const SIGN_IN_SCOPES = Object.keys(SIGN_IN_SCOPE_TEXT);
