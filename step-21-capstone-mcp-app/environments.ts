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
  /** The Worker's name. */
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
  // data is whatever database .env names: the dev branch of the Neon project
  // "stockroom-inventory". Without .env only the tests have a database.
  development: {
    worker: "learn-mcp-step-21-dev",
    url: "http://localhost:8787",
    domains: [],
    authDb: { name: "learn-mcp-step-21-dev-auth", id: LOCAL_D1 },
    hyperdrive: { HYPERDRIVE: NO_ID },
  },
  // Made-up companies only, never a customer's data. Its Hyperdrive config is in
  // front of the Neon branch step-21-staging, with query caching off.
  staging: {
    worker: "learn-mcp-step-21-staging",
    url: "https://learn-mcp-step-21-staging.syedshahmirsultan2.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-21-staging-auth", id: "083a23d1-28e5-44df-9659-b640001ca039" },
    hyperdrive: { HYPERDRIVE: "417cb63ba5fc4676b67d9b3d4572edc9" },
  },
  // On step 21's own Cloudflare account and Neon project. Query caching is off
  // in the Hyperdrive config, and must stay off (SECURITY.md, section 4).
  production: {
    worker: "learn-mcp-step-21",
    url: "https://learn-mcp-step-21.syedshahmirsultan2.workers.dev",
    domains: [],
    authDb: { name: "learn-mcp-step-21-auth", id: "c46f55cc-82ff-4bcf-80c6-00ebda334aa7" },
    hyperdrive: { HYPERDRIVE: "5c1d4df16b11444c8de6e96d64e8c669" },
  },
};

/** For the scripts: the deployed environment named on the command line. */
export function deployedEnvironment(name: string | undefined): Environment {
  if (name === "staging" || name === "production") return ENVIRONMENTS[name];
  throw new Error(`Say which environment: staging or production (got "${name ?? ""}").`);
}
