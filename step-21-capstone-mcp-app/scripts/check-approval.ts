/**
 * Stops a release unless GitHub really asks a person before production.
 *
 * GitHub makes an environment that doesn't exist yet by itself, with no rules:
 * the production job would then run without anybody's approval. So the staging
 * job asks GitHub first. It needs GITHUB_REPOSITORY and GITHUB_TOKEN (CI has both).
 */
const environment = "step-21-production";
const res = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${process.env.GITHUB_REPOSITORY}/environments/${environment}`, {
  headers: { Accept: "application/vnd.github+json", ...(process.env.GITHUB_TOKEN && { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }) },
});
const rules = res.ok ? ((await res.json()) as { protection_rules?: { type: string; reviewers?: unknown[] }[] }).protection_rules : [];
if (!rules?.some((r) => r.type === "required_reviewers" && r.reviewers?.length)) {
  console.error(
    `Production has no required reviewer (GitHub answered HTTP ${res.status}). In your fork: Settings > Environments > ${environment} > Required reviewers. Add yourself, save, then run this job again.`,
  );
  process.exit(1);
}
console.log("Production waits for a reviewer's approval.");

export {};
