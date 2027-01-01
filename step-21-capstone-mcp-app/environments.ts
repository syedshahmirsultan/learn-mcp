/**
 * What differs between development, staging and production, and nothing else.
 *
 * cloudflare.config.ts picks one of these by mode. The scripts that need an ID
 * or an address (scripts/hyperdrive.ts, verify-email.ts, oracle.ts) read it
 * from here too, so every ID is written down once. test/environments.test.ts
 * fails if two environments ever share one.
 *
 * NO SECRETS HERE: this file is public. IDs and addresses are not secrets, and
 * they are useless without a login. Passwords and keys are listed in SECURITY.md.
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
const LOCAL_D1 = "00000000-0000-4000-8000-000000000021";

export const ENVIRONMENTS: Record<EnvironmentName, Environment> = {
  // Runs only on your computer (npm run dev), and in the tests. The business
  // data is whatever database .env names. Step 21 has no dev branch of its own
  // (Neon's free plan allows 10), so without .env only the tests have a database.
  development: {
    worker: "learn-mcp-step-21-dev",
    url: "http://localhost:8787",
    domains: [],
    authDb: { name: "learn-mcp-step-21-dev-auth", id: LOCAL_D1 },
    settingsCacheId: NO_ID,
    hyperdrive: { HYPERDRIVE: NO_ID },
  },
  // NOT CREATED in step 21: the free plans have no room for a second set (10 D1
  // databases, 10 Hyperdrive configs, 10 Neon branches). The zeros make a deploy
  // to staging fail. To add it, create the resources and put their IDs here.
  staging: {
    worker: "learn-mcp-step-21-staging",
    url: "https://learn-mcp-step-21-staging.syedshahmirsultan1.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-21-staging-auth", id: "00000000-0000-4000-8000-000000000000" },
    settingsCacheId: "00000000000000000000000000000000",
    hyperdrive: { HYPERDRIVE: "00000000000000000000000000000000" },
  },
  // NOT CREATED yet. The zeros make a deploy fail, so step 21 can never write to
  // step 20's databases. Before the first deploy, create step 21's own D1, KV,
  // Neon and Hyperdrive (query caching off), and put their IDs here.
  production: {
    worker: "learn-mcp-step-21",
    url: "https://learn-mcp-step-21.syedshahmirsultan1.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-21-auth", id: "00000000-0000-4000-8000-000000000001" },
    settingsCacheId: "00000000000000000000000000000000",
    hyperdrive: { HYPERDRIVE: "00000000000000000000000000000000" },
  },
};

/** For the scripts: the deployed environment named on the command line. */
export function deployedEnvironment(name: string | undefined): Environment {
  if (name === "staging" || name === "production") return ENVIRONMENTS[name];
  throw new Error(`Say which environment: staging or production (got "${name ?? ""}").`);
}
