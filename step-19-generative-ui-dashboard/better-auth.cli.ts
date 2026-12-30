/**
 * Config for Better Auth's CLI only (`npm run auth:generate`).
 *
 * The CLI runs in Node, where D1 and `cloudflare:workers` don't exist. D1 is
 * SQLite, so we hand the same createAuth() an EMPTY in-memory SQLite database
 * from Node's built-in node:sqlite. The CLI compares our plugins' schema with
 * that empty database and writes every table it needs, as SQLite SQL, into
 * migrations/0001_better_auth.sql, which `cf d1 migrations apply <id> --dir migrations` then applies to D1.
 * Never deployed; the Worker uses src/auth/index.ts.
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth/create-auth";

export const auth = createAuth({
  // Typed as D1 so createAuth stays Worker-shaped; Better Auth only needs a
  // SQLite database here and detects node:sqlite by itself.
  db: new DatabaseSync(":memory:") as unknown as D1Database,
  baseURL: "http://localhost:8787",
  secret: "cli-only-not-a-real-secret-cli-only-not-a-real-secret",
});
