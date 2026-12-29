/**
 * npm run auth:verify-email -- someone@example.com            (local D1, for npm run dev)
 * npm run auth:verify-email:staging -- someone@example.com    (staging's sign-in database)
 * npm run auth:verify-email:remote -- someone@example.com     (production's sign-in database)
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
import { ENVIRONMENTS } from "../environments.ts";

const args = process.argv.slice(2);
const environment = args.includes("--remote") ? "production" : args.includes("--staging") ? "staging" : "development";
const email = args.find((a) => !a.startsWith("--"));
if (!email || !/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)) {
  console.error("Usage: npm run auth:verify-email[:staging|:remote] -- someone@example.com");
  process.exit(1);
}
// cf d1 takes the database ID, not its name.
const databaseId = ENVIRONMENTS[environment].authDb.id;
// The address is a query parameter (?), never pasted into the SQL text.
const sql = `UPDATE "user" SET "emailVerified" = 1 WHERE lower("email") = lower(?)`;
const result = spawnSync(
  process.execPath,
  ["node_modules/cf/bin/cf", "d1", "raw", databaseId, ...(environment === "development" ? ["--local"] : []), "--sql", sql, "--params", email],
  { stdio: "inherit" },
);
process.exit(result.status ?? 1);
