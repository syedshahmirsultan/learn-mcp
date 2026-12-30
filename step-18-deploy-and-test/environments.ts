/**
 * What differs between development, staging and production, and nothing else.
 *
 * cloudflare.config.ts picks one of these by mode. The scripts that need an ID
 * or an address (scripts/hyperdrive.ts, verify-email.ts, oracle.ts) read it
 * from here too, so every ID is written down once. test/environments.test.ts
 * fails if two environments ever share one.
 *
 * NO SECRETS HERE: this file is public. IDs and addresses are not secrets, and
 * they are useless without a login. Passwords and keys are listed in plan.md.
 */
export interface Environment {
  /** The Worker's name. The queues and the Workflow are named after it. */
  worker: string;
  /** Public origin, without a slash at the end. A sign-in token is made for this address only. */
  url: string;
  /**
   * Custom domains, which cf deploy attaches. Empty: the Worker is reached on
   * workers.dev. To use a domain (it must be active on this Cloudflare
   * account): domains: ["mcp.example.com"], and url: "https://mcp.example.com".
   * workers.dev then switches off, and everybody has to sign in again.
   */
  domains: string[];
  /** The sign-in database (D1). */
  authDb: { name: string; id: string };
  /** The company settings cache (KV). */
  settingsCacheId: string;
  /** Hyperdrive configs by binding name. HYPERDRIVE is the shared Neon database. */
  hyperdrive: { HYPERDRIVE: string; HYPERDRIVE_ENTERPRISE_1?: string };
}

export type EnvironmentName = "development" | "staging" | "production";

// Local resources need no real ID (cf only wants one that looks real). These can't exist on Cloudflare, so a
// deploy that used them by mistake would be refused.
const NO_ID = "0".repeat(32);
const LOCAL_D1 = "00000000-0000-4000-8000-000000000018";

export const ENVIRONMENTS: Record<EnvironmentName, Environment> = {
  // Runs only on your computer (npm run dev), and in the tests. The business
  // data is the step-18-dev Neon branch, through the string in .env.
  development: {
    worker: "learn-mcp-step-18-dev",
    url: "http://localhost:8787",
    domains: [],
    authDb: { name: "learn-mcp-step-18-dev-auth", id: LOCAL_D1 },
    settingsCacheId: NO_ID,
    hyperdrive: { HYPERDRIVE: NO_ID },
  },
  // Neon branch step-18-staging.
  staging: {
    worker: "learn-mcp-step-18-staging",
    url: "https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-18-staging-auth", id: "3843f0f6-a612-4b90-9e99-20779a30d9db" },
    settingsCacheId: "97fe57695e854a6a824d7aab823d7a52",
    hyperdrive: { HYPERDRIVE: "7c6cc396f345439792944ceec5880053" },
  },
  // Neon branch step-18.
  production: {
    worker: "learn-mcp-step-18",
    url: "https://learn-mcp-step-18.syedshahmirsultan1.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-18-auth", id: "380687ea-18a7-47c5-a359-476925dc6373" },
    settingsCacheId: "9279c13361cf46e790eb3e0cc4dbf6d3",
    hyperdrive: { HYPERDRIVE: "f5968d256c7d4c03a43d56a02eb0a2cb" },
  },
};

/** For the scripts: the deployed environment named on the command line. */
export function deployedEnvironment(name: string | undefined): Environment {
  if (name === "staging" || name === "production") return ENVIRONMENTS[name];
  throw new Error(`Say which environment: staging or production (got "${name ?? ""}").`);
}
