/**
 * Gives the connector role (stockroom_app) a new random password on one
 * branch, and saves the connector's connection string to a git-ignored file:
 *
 * npm run db:set-app-password          -> the dev branch (.env.dev). Writes
 *   CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to .env, which
 *   cf dev reads, so `npm run dev` reaches your dev branch as stockroom_app,
 *   the same role production uses through Hyperdrive.
 *
 * npm run db:set-app-password:step-21  -> the production branch (.env.step-21).
 *   Writes APP_DATABASE_URL to .env.step-21, for `npm run hyperdrive:create`
 *   or `npm run hyperdrive:update`.
 *
 * npm run db:set-app-password:staging  -> the step-21-staging branch
 *   (.env.step-21-staging), the same way, for the :staging commands.
 *
 * Run it after the branch's migrations (the role is made by migration 0001),
 * and again whenever you want to rotate the password. After rotating
 * step-21, run `npm run hyperdrive:update` so every Hyperdrive config (shared
 * and dedicated) uses the new one: the role belongs to the branch, so one
 * password covers all its databases.
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { setAppRolePassword } from "../db/app-role.ts";
import { describeTarget } from "../db/migrate.ts";
import { DEDICATED, withDatabase } from "./tenant-databases.ts";

const TARGETS = {
  dev: { file: ".env", key: "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE" },
  "step-21": { file: ".env.step-21", key: "APP_DATABASE_URL" },
  staging: { file: ".env.step-21-staging", key: "APP_DATABASE_URL" },
} as const;

const target = process.argv[2] as keyof typeof TARGETS;
if (!(target in TARGETS)) {
  console.error(`Usage: set-app-password.ts <${Object.keys(TARGETS).join(" | ")}>`);
  process.exit(1);
}
const ownerUrl = process.env.MIGRATION_DATABASE_URL;
if (!ownerUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}

const appUrl = await setAppRolePassword(ownerUrl);
const { file, key } = TARGETS[target];
setLine(file, key, appUrl);
// The role and its password cover every database on the branch. For local
// dev, cf dev also needs one string per dedicated database binding.
if (target === "dev") {
  for (const d of DEDICATED) {
    setLine(file, `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${d.binding}`, withDatabase(appUrl, d.database));
  }
}
// Never print the string itself: it holds the password.
console.log(`New password set for ${describeTarget(appUrl)}; saved as ${key} in ${file}.`);

/** Replaces KEY=... in a .env file, or adds it, leaving every other line alone. */
function setLine(path: string, name: string, value: string): void {
  const lines = existsSync(path) ? readFileSync(path, "utf8").split(/\r?\n/) : [];
  const line = `${name}='${value}'`;
  const i = lines.findIndex((l) => l.startsWith(`${name}=`));
  if (i >= 0) lines[i] = line;
  else lines.splice(lines.length && lines[lines.length - 1] === "" ? lines.length - 1 : lines.length, 0, line);
  writeFileSync(path, lines.join("\n").replace(/\n*$/, "\n"));
}
