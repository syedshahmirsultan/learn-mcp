import type { AccessControl, Role } from "better-auth/plugins/access";
import { adminAc, defaultAc, memberAc } from "better-auth/plugins/organization/access";

/**
 * THE TWO ROLES in a company (NOTES.md, Part 1):
 *
 * - staff    sees everything, records stock, receives deliveries, writes drafts
 * - manager  also places and cancels orders, and looks after products,
 *            suppliers, people and settings. Whoever creates a company is its
 *            first manager.
 *
 * This is the one list of them. The role is saved in D1 (member.role) and read
 * again on every request, never taken from the token.
 */
export const COMPANY_ROLES = ["staff", "manager"] as const;
export type CompanyRole = (typeof COMPANY_ROLES)[number];

/**
 * A role as the database has it. Anything that isn't exactly "manager" counts
 * as staff, the smaller of the two: a word we don't know must never give rights.
 */
export const asCompanyRole = (saved: unknown): CompanyRole => (saved === "manager" ? "manager" : "staff");

/**
 * The same two for Better Auth's organization plugin, which knows only owner,
 * admin and member by itself. They decide what its OWN endpoints allow. Most of
 * those are closed to browsers anyway (BROWSER_COMPANY_ROUTES in create-auth.ts).
 */
export const PLUGIN_ROLES: { ac: AccessControl; roles: Record<CompanyRole, Role> } = {
  // The plugin wants the general type, and TypeScript can't see that this fits.
  ac: defaultAc as unknown as AccessControl,
  roles: { manager: defaultAc.newRole(adminAc.statements), staff: defaultAc.newRole(memberAc.statements) },
};
