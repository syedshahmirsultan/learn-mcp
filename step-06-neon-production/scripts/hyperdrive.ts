/**
 * npm run hyperdrive:create  -> creates the Hyperdrive config learn-mcp-step-06
 * npm run hyperdrive:update  -> gives it the connector's current password
 *
 * Both read APP_DATABASE_URL from .env.step-06 (written by
 * `npm run db:set-app-password:step-06`): the step-06 branch's DIRECT
 * connection string (no -pooler: Hyperdrive does the pooling) as the
 * connector role stockroom_app. The string goes to Wrangler as an argument
 * of a child process, so it never lands in your shell history or a log.
 *
 * Query caching is OFF. Hyperdrive's cache keys a result on the query text and
 * its parameters. Our queries set the company per transaction with
 * set_config('app.tenant_id', ...), which the cache can't see, so company B
 * running the same SELECT as company A could get A's cached rows
 * (book lesson 19.9).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const NAME = "learn-mcp-step-06";

const action = process.argv[2];
const url = process.env.APP_DATABASE_URL;
if ((action !== "create" && action !== "update") || !url) {
  console.error("Usage: npm run hyperdrive:create | hyperdrive:update (needs APP_DATABASE_URL in .env.step-06)");
  process.exit(1);
}
if (new URL(url).hostname.includes("-pooler")) {
  console.error("APP_DATABASE_URL must be the DIRECT string (no -pooler); Hyperdrive pools connections itself.");
  process.exit(1);
}

let args: string[];
if (action === "create") {
  args = ["hyperdrive", "create", NAME, `--connection-string=${url}`, "--caching-disabled"];
} else {
  // Update the config this step's wrangler.jsonc is bound to.
  const config = readFileSync("wrangler.jsonc", "utf8");
  const id = /"binding":\s*"HYPERDRIVE",\s*"id":\s*"([0-9a-f]{32})"/.exec(config)?.[1];
  if (!id) {
    console.error('No HYPERDRIVE binding with an id in wrangler.jsonc. Run "npm run hyperdrive:create" first.');
    process.exit(1);
  }
  args = ["hyperdrive", "update", id, `--connection-string=${url}`, "--caching-disabled"];
}

// Run Wrangler's own script with this Node, with no shell in between: a
// shell (cmd.exe on Windows) would treat the "&" in the connection string's
// query (?sslmode=require&channel_binding=...) as a command separator.
const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], { stdio: "inherit" });
process.exit(result.status ?? 1);
