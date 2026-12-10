/**
 * npm run auth:verify-email -- someone@example.com            (local D1, for npm run dev)
 * npm run auth:verify-email:remote -- someone@example.com     (the deployed sign-in database)
 *
 * Marks one user's email as verified. This server sends no email, so it can't
 * verify anyone itself, and an invitation can only be accepted with a
 * verified email that matches it (TENANCY.md). Until the server can send a
 * verification email, the OPERATOR stands in for it: run this only after
 * checking, outside the app, that the person really owns that address.
 * It's a named script rather than a hand-typed query (book lesson 18.14).
 */
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const where = args.includes("--remote") ? "--remote" : "--local";
const email = args.find((a) => !a.startsWith("--"));
// Strict: the address goes into a SQL statement (wrangler d1 execute takes no
// parameters), so allow no quotes, spaces or semicolons at all.
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  console.error("Usage: npm run auth:verify-email[:remote] -- someone@example.com");
  process.exit(1);
}
const sql = `UPDATE "user" SET "emailVerified" = 1 WHERE lower("email") = lower('${email}')`;
const result = spawnSync(
  process.execPath,
  ["node_modules/wrangler/bin/wrangler.js", "d1", "execute", "learn-mcp-step-08-auth", where, "--command", sql],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
