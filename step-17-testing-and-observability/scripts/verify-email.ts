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
 *
 * cf d1 commands reach the REMOTE database unless they say --local (the
 * opposite of Wrangler), so this script always passes one or the other.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const email = args.find((a) => !a.startsWith("--"));
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  console.error("Usage: npm run auth:verify-email[:remote] -- someone@example.com");
  process.exit(1);
}
// cf d1 takes the database ID, not its name: read AUTH_DB's id from cloudflare.config.ts.
const config = readFileSync("cloudflare.config.ts", "utf8");
const databaseId = /AUTH_DB:\s*bindings\.d1\(\{[^}]*id:\s*"([0-9a-f-]{36})"/.exec(config)?.[1];
if (!databaseId) {
  console.error("No AUTH_DB database id in cloudflare.config.ts.");
  process.exit(1);
}
// The address is a query parameter (?), never pasted into the SQL text.
const sql = `UPDATE "user" SET "emailVerified" = 1 WHERE lower("email") = lower(?)`;
const result = spawnSync(
  process.execPath,
  ["node_modules/cf/bin/cf", "d1", "raw", databaseId, ...(remote ? [] : ["--local"]), "--sql", sql, "--params", email],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
