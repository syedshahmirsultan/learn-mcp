/**
 * Decides which version of a deployed Worker gets the requests.
 *
 *   npm run traffic -- staging                       show what runs now, and earlier deployments
 *   npm run traffic -- staging <old>=90 <new>=10     split the traffic
 *   npm run traffic -- staging <old>=100             roll back: all of it to one version
 *
 * Add --dry-run to check without changing anything. Keep the versions in the
 * same order from one split to the next, so that a Durable Object that has
 * moved to the new version stays there.
 *
 * It changes only which code runs. Databases, settings and messages in the
 * queues stay as they are.
 */
import { spawnSync } from "node:child_process";
import { deployedEnvironment } from "../environments.ts";

const [target = "", ...rest] = process.argv.slice(2);
const { worker } = deployedEnvironment(target);
const dryRun = rest.includes("--dry-run");
const versions = rest
  .filter((a) => a !== "--dry-run")
  .map((a) => {
    const [, version_id, percent] = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})=(\d{1,3})$/.exec(a) ?? [];
    if (!version_id) stop(`"${a}" isn't <version id>=<percent>, such as 023e105f-2a42-4f8b-a1c1-73f6a2a30c0f=10.`);
    return { version_id, percentage: Number(percent) };
  });

if (versions.length === 0) {
  cf(["workers", "deployments", "list", "--worker", worker, "--per-page", "5"]);
} else {
  if (versions.length > 2) stop("Cloudflare can split traffic between two versions at most.");
  if (versions.reduce((sum, v) => sum + v.percentage, 0) !== 100) stop("The percentages must add up to 100.");
  cf(["workers", "deployments", "create", "--worker", worker, "--strategy", "percentage", "--versions", JSON.stringify(versions), ...(dryRun ? ["--dry-run"] : [])]);
  console.log(dryRun ? "\nNothing was changed." : `\n${worker}: ${versions.map((v) => `${v.percentage}% ${v.version_id}`).join(", ")}`);
}

function cf(args: string[]): void {
  // Started with node itself and without a shell, so the JSON arrives unchanged on Windows too.
  const { status } = spawnSync(process.execPath, ["node_modules/cf/bin/cf", ...args], { stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
