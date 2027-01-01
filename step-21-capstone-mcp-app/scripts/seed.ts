/**
 * MADE-UP DATA for the DEVELOPMENT and STAGING branches. Never for production:
 * there is no npm script for it, on purpose.
 *
 * npm run db:seed
 *   Both sample companies, under IDs of their own (db/seed/samples.ts). Nobody
 *   can sign in to them: they are there to look at in Neon, and to see that
 *   two companies share the tables.
 *
 * npm run db:seed -- --org <company id> --sample grocery|stationery
 *   One sample into a company you can sign in to. whoami shows its ID. Only
 *   into an empty company. For staging: npm run db:seed:staging -- --org ...
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";
import { loadSample } from "../db/seed/load.ts";
import { SAMPLES, type Sample, type SampleName } from "../db/seed/samples.ts";

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
const { values } = parseArgs({ options: { "staging-branch": { type: "boolean" }, org: { type: "string" }, sample: { type: "string" } } });
if (Boolean(values.org) !== Boolean(values.sample) || (values.sample && !(values.sample in SAMPLES))) {
  console.error(`Usage: npm run db:seed [-- --org <company id> --sample ${Object.keys(SAMPLES).join("|")}]`);
  process.exit(1);
}

// Staging is for companies that somebody can sign in to.
if (process.argv.includes("--staging-branch") && !values.org) {
  console.error("On staging, name the company: --org <company id>. whoami shows it.");
  process.exit(1);
}

const todo: [orgId: string, sample: Sample][] = values.org
  ? [[values.org, SAMPLES[values.sample as SampleName]]]
  : Object.values(SAMPLES).map((s) => [s.orgId, s]);

const db = new pg.Client({ connectionString: url });
await db.connect();
console.log(`Adding sample data to ${describeTarget(url)}`);
let failed = false;
for (const [orgId, sample] of todo) {
  try {
    await loadSample(db, orgId, "sample-data", sample);
    console.log(`  ${orgId}: ${sample.name}, ${sample.products.length} products, ${sample.suppliers.length} suppliers, ${sample.orders.length} orders`);
  } catch (err) {
    failed = true;
    console.error(`  ${orgId}: ${(err as Error).message}`);
  }
}
await db.end();
if (failed) process.exit(1);
