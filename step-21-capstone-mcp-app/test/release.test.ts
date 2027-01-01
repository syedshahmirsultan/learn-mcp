import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import workflow from "../../.github/workflows/step-21-checks.yml?raw";
import security from "../SECURITY.md?raw";
import lock from "../package-lock.json?raw";
import manifest from "../package.json";

// What stands between a mistake and production (SECURITY.md, R18 and R19), and
// whether the threat model itself can be believed.

/** One job of the workflow: from its name to the next job's. */
const job = (name: string) => {
  const text = new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, "m").exec(workflow.replaceAll("\r\n", "\n"))?.[1];
  expect(text, `the job ${name}`).toBeTruthy();
  return text!;
};

describe("the release pipeline", () => {
  it("builds only what passed every check", () => {
    expect(job("architecture")).toMatch(/check-architecture\.sh[\s\S]*check-secrets\.sh[\s\S]*npm audit --omit=dev --audit-level=high/);
    expect(job("types-and-widgets")).toMatch(/npm run typecheck[\s\S]*npm run test:widgets/);
    expect(job("server")).toContain("npx vitest run --shard=");
    expect(job("build")).toContain("needs: [architecture, types-and-widgets, server]");
    // A check that may fail would be no check.
    expect(workflow).not.toContain("continue-on-error");
  });

  it("deploys from main only, staging before production, and never builds again", () => {
    for (const name of ["staging", "production"]) {
      expect(job(name)).toContain("if: github.event_name == 'push' && github.ref == 'refs/heads/main'");
      expect(job(name)).toContain(`environment: step-21-${name}\n`);
      expect(job(name)).toContain(`name: build-${name}-\${{ github.sha }}`);
      expect(job(name)).not.toContain("npm run build");
    }
    expect(job("staging")).toContain("needs: build");
    expect(job("staging")).toMatch(/smoke -- staging[\s\S]*check-approval\.ts/);
    expect(job("production")).toContain("needs: staging");
    expect(job("production")).toMatch(/--prebuilt --mode production/);
  });

  it("gives a deploy token only to the two jobs that deploy, and no secret to a pull request", () => {
    expect(workflow.match(/CLOUDFLARE_API_TOKEN: \$\{\{/g)).toHaveLength(2);
    for (const name of ["architecture", "types-and-widgets", "server", "build"]) expect(job(name)).not.toContain("CLOUDFLARE_API_TOKEN");
    expect(workflow).not.toMatch(/^ *pull_request/m);
    expect(workflow).toMatch(/^permissions:\r?\n  contents: read/m);
  });
});

describe("the packages", () => {
  it("are pinned to one version each, and the lock file agrees", () => {
    const wanted = { ...manifest.dependencies, ...manifest.devDependencies };
    for (const [name, version] of Object.entries(wanted)) expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    const root = (JSON.parse(lock) as { packages: Record<string, { dependencies?: object; devDependencies?: object }> }).packages[""];
    expect({ ...root.dependencies, ...root.devDependencies }).toEqual(wanted);
  });
});

describe("SECURITY.md", () => {
  // The glob leaves out the file it is written in.
  const tests = new Set(["test/release.test.ts", ...Object.keys(import.meta.glob("./**/*.test.ts")).map((path) => path.replace("./", "test/"))]);

  it("names a test that exists for every risk", () => {
    const risks = security.split("\n").filter((line) => /^\| R\d+ \|/.test(line));
    expect(risks.map((r) => Number(/R(\d+)/.exec(r)![1]))).toEqual(risks.map((_, i) => i + 1));
    expect(risks.length).toBeGreaterThanOrEqual(19);
    for (const risk of risks) expect(risk, risk.slice(0, 60)).toMatch(/`test\/[^`]+`[^|]*\|\s*$/);
    for (const [, path] of security.matchAll(/`(test\/[a-z/-]+\.test\.ts)`/g)) expect(tests.has(path), path).toBe(true);
  });

  it("lists every tool and every secret the server has", () => {
    const sources = Object.entries(env.TEST_SOURCES as Record<string, string>).filter(([path]) => path.startsWith("src/tools/"));
    const names = sources.flatMap(([, text]) => /register(?:App)?Tool\(\s*(?:server,\s*)?"([a-z_]+)"/.exec(text)?.[1] ?? []);
    expect(names.length).toBeGreaterThanOrEqual(23);
    for (const name of [...names, "BETTER_AUTH_SECRET", "CONFIRMATION_SECRET", "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"]) expect(security, name).toContain(`\`${name}\``);
  });
});
