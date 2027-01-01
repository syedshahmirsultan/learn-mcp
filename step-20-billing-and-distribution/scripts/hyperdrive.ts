/**
 * YOU run these in your own terminal, in this step's folder, never Claude:
 * the request holds the connector role's password
 * (docs/cloudflare-cli-with-your-agent.md, "Hyperdrive: the command you run").
 *
 * npm run hyperdrive:create:staging -- <BINDING>  -> creates staging's Hyperdrive config for one tenant database
 *   (HYPERDRIVE = the shared database; HYPERDRIVE_ENTERPRISE_1 = the dedicated
 *   one). Give Claude only the id it prints, for environments.ts.
 * npm run hyperdrive:update:staging               -> gives EVERY staging config in environments.ts the
 *   connector's current password (run it after db:set-app-password:staging).
 * npm run hyperdrive:create and hyperdrive:update do the same for production.
 *
 * They read APP_DATABASE_URL from .env.step-20-staging or .env.step-20 (written
 * by db:set-app-password:staging or :step-20): that branch's DIRECT (no
 * -pooler) connection string as the connector role stockroom_app. Roles belong
 * to a Neon branch, not to one database, so the same role and password reach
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
import { deployedEnvironment } from "../environments.ts";
import { ALL, SHARED, type TenantDatabase } from "./tenant-databases.ts";

const [action, environmentArg, bindingArg] = process.argv.slice(2);
const url = process.env.APP_DATABASE_URL;
if ((action !== "create" && action !== "update") || !url || (action === "create" && !bindingArg)) {
  console.error(
    "Usage: npm run hyperdrive:create[:staging] -- <BINDING> | npm run hyperdrive:update[:staging] (needs APP_DATABASE_URL, see .env.example)",
  );
  process.exit(1);
}
const environment = deployedEnvironment(environmentArg);
const origin = new URL(url);
if (origin.hostname.includes("-pooler")) {
  console.error("APP_DATABASE_URL must be the DIRECT string (no -pooler); Hyperdrive pools connections itself.");
  process.exit(1);
}

/** The request body for one tenant database: same host, role and password, its own database name. */
function body(db: TenantDatabase): string {
  return JSON.stringify({
    name: environment.worker + db.hyperdriveSuffix,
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

/** The config's id, or undefined while environments.ts still has zeros there. */
const idOf = (binding: string): string | undefined => {
  const id = environment.hyperdrive[binding as keyof typeof environment.hyperdrive];
  return id && !/^0+$/.test(id) ? id : undefined;
};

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
      // Step 20 is deployed without the dedicated binding (see cloudflare.config.ts).
      console.log(`Skipped ${db.binding}: environments.ts has no id for it.`);
      continue;
    }
    if (!id) {
      console.error(`environments.ts has no ${db.binding} id for ${environment.worker}. Create the config first (hyperdrive:create).`);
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
