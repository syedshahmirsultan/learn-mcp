/**
 * YOU run these in your own terminal, in this step's folder, never Claude:
 * the request holds the connector role's password
 * (docs/cloudflare-cli-with-your-agent.md, "Hyperdrive: the command you run").
 *
 * npm run hyperdrive:create -- <BINDING>  -> creates the Hyperdrive config for one tenant database
 *   (HYPERDRIVE = the shared database, learn-mcp-step-12; HYPERDRIVE_ENTERPRISE_1
 *   = the dedicated one, learn-mcp-step-12-enterprise-1). Give Claude only the
 *   id it prints, for that binding in cloudflare.config.ts.
 * npm run hyperdrive:update               -> gives EVERY config in cloudflare.config.ts the
 *   connector's current password (run it after db:set-app-password:step-12).
 *
 * Both read APP_DATABASE_URL from .env.step-12 (written by
 * db:set-app-password:step-12): the step-12 branch's DIRECT (no -pooler)
 * connection string as the connector role stockroom_app. Roles belong to a
 * Neon branch, not to one database, so the same role and password reach
 * every tenant database on the branch; only the database name differs.
 *
 * This script builds the request body in memory and hands it to `cf hyperdrive
 * create --body` (or `edit`) as an argument of a child process, so the
 * password never lands in a file, your shell history or a log. That replaces
 * the hand-edited hyperdrive.json the guide describes, with the same result.
 *
 * Query caching is OFF. Hyperdrive's cache keys a result on the query text and
 * its parameters. Our queries set the company per transaction with
 * set_config('app.tenant_id', ...), which the cache can't see, so company B
 * running the same SELECT as company A could get A's cached rows
 * (book lesson 19.9).
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ALL, SHARED, type TenantDatabase } from "./tenant-databases.ts";

const [action, bindingArg] = process.argv.slice(2);
const url = process.env.APP_DATABASE_URL;
if ((action !== "create" && action !== "update") || !url || (action === "create" && !bindingArg)) {
  console.error(
    "Usage: npm run hyperdrive:create -- <BINDING> | npm run hyperdrive:update (needs APP_DATABASE_URL in .env.step-12)",
  );
  process.exit(1);
}
const origin = new URL(url);
if (origin.hostname.includes("-pooler")) {
  console.error("APP_DATABASE_URL must be the DIRECT string (no -pooler); Hyperdrive pools connections itself.");
  process.exit(1);
}

/** The request body for one tenant database: same host, role and password, its own database name. */
function body(db: TenantDatabase): string {
  return JSON.stringify({
    name: db.hyperdriveName,
    origin: {
      scheme: "postgres",
      host: origin.hostname,
      port: Number(origin.port || 5432),
      database: db.database,
      user: decodeURIComponent(origin.username),
      password: decodeURIComponent(origin.password),
    },
    caching: { disabled: true },
  });
}

const config = readFileSync("cloudflare.config.ts", "utf8");
const idOf = (binding: string) =>
  new RegExp(String.raw`${binding}:\s*bindings\.hyperdrive\(\{\s*id:\s*"([0-9a-f]{32})"`).exec(config)?.[1];

if (action === "create") {
  const db = ALL.find((d) => d.binding === bindingArg);
  if (!db) {
    console.error(`Unknown binding ${bindingArg}. Known: ${ALL.map((d) => d.binding).join(", ")}`);
    process.exit(1);
  }
  run(["hyperdrive", "create", "--body", body(db)]);
} else {
  for (const db of ALL) {
    const id = idOf(db.binding);
    if (!id && db !== SHARED) {
      // Step 12 is configured without the dedicated binding (see cloudflare.config.ts).
      console.log(`Skipped ${db.binding}: cloudflare.config.ts has no binding for it.`);
      continue;
    }
    if (!id) {
      console.error(`No ${db.binding} binding with an id in cloudflare.config.ts. Run "npm run hyperdrive:create -- ${db.binding}" first.`);
      process.exit(1);
    }
    run(["hyperdrive", "edit", id, "--body", body(db)]);
  }
}

// Run cf's own script with this Node, with no shell in between: a shell
// (cmd.exe on Windows) would mangle the JSON's quotes, and the password could
// hold characters a shell treats specially.
function run(args: string[]): void {
  const result = spawnSync(process.execPath, ["node_modules/cf/bin/cf", ...args], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
