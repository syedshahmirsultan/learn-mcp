/**
 * npm run hyperdrive:create -- <BINDING>  -> creates the Hyperdrive config for one tenant database
 *   (HYPERDRIVE = the shared database, learn-mcp-step-08; HYPERDRIVE_ENTERPRISE_1
 *   = the dedicated one, learn-mcp-step-08-enterprise-1). Paste the id it
 *   prints into that binding in wrangler.jsonc.
 * npm run hyperdrive:update               -> gives EVERY config in wrangler.jsonc the
 *   connector's current password (run it after db:set-app-password:step-08).
 *
 * Both read APP_DATABASE_URL from .env.step-08 (written by
 * `npm run db:set-app-password:step-08`): the step-08 branch's DIRECT
 * connection string (no -pooler: Hyperdrive does the pooling) as the
 * connector role stockroom_app. Roles belong to a Neon branch, not to one
 * database, so the same role and password reach every tenant database on the
 * branch; only the database name differs. The string goes to Wrangler as an
 * argument of a child process, so it never lands in your shell history or a log.
 *
 * Query caching is OFF. Hyperdrive's cache keys a result on the query text and
 * its parameters. Our queries set the company per transaction with
 * set_config('app.tenant_id', ...), which the cache can't see, so company B
 * running the same SELECT as company A could get A's cached rows
 * (book lesson 19.9).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ALL, withDatabase } from "./tenant-databases.ts";

const [action, bindingArg] = process.argv.slice(2);
const url = process.env.APP_DATABASE_URL;
if ((action !== "create" && action !== "update") || !url || (action === "create" && !bindingArg)) {
  console.error(
    "Usage: npm run hyperdrive:create -- <BINDING> | npm run hyperdrive:update (needs APP_DATABASE_URL in .env.step-08)",
  );
  process.exit(1);
}
if (new URL(url).hostname.includes("-pooler")) {
  console.error("APP_DATABASE_URL must be the DIRECT string (no -pooler); Hyperdrive pools connections itself.");
  process.exit(1);
}

const config = readFileSync("wrangler.jsonc", "utf8");
const idOf = (binding: string) =>
  new RegExp(`"binding":\s*"${binding}",\s*"id":\s*"([0-9a-f]{32})"`).exec(config)?.[1];

if (action === "create") {
  const db = ALL.find((d) => d.binding === bindingArg);
  if (!db) {
    console.error(`Unknown binding ${bindingArg}. Known: ${ALL.map((d) => d.binding).join(", ")}`);
    process.exit(1);
  }
  run(["hyperdrive", "create", db.hyperdriveName, `--connection-string=${withDatabase(url, db.database)}`, "--caching-disabled"]);
} else {
  for (const db of ALL) {
    const id = idOf(db.binding);
    if (!id) {
      console.error(`No ${db.binding} binding with an id in wrangler.jsonc. Run "npm run hyperdrive:create -- ${db.binding}" first.`);
      process.exit(1);
    }
    run(["hyperdrive", "update", id, `--connection-string=${withDatabase(url, db.database)}`, "--caching-disabled"]);
  }
}

// Run Wrangler's own script with this Node, with no shell in between: a
// shell (cmd.exe on Windows) would treat the "&" in the connection string's
// query (?sslmode=require&channel_binding=...) as a command separator.
function run(args: string[]): void {
  const result = spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
