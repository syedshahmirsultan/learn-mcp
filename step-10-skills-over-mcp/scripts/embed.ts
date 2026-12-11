/**
 * npm run embed -- --org <company id> --policies company-a [--org <id> --policies company-b ...]
 *   -> your dev branch (.env.dev)
 * npm run embed:step-10 -- (the same arguments)
 *   -> the step-10 branch (.env.step-10)
 *
 * For each company: splits policies/<folder>/*.md into one passage per
 * numbered rule, embeds them with bge-m3 and loads them into that company's
 * database (the shared one, or its dedicated one if the tenants table says
 * so), then embeds the company's product descriptions. Safe to run again:
 * unchanged documents and products that already have a vector are skipped.
 * Your company id is the orgId the whoami tool shows.
 *
 * THE MODEL CALL: the Workers AI REST API, with an API token from the
 * git-ignored file .env.workers-ai (see .env.example):
 *   WORKERS_AI_API_TOKEN   a token with Workers AI Read and Workers AI Edit
 *   WORKERS_AI_ACCOUNT_ID  your Cloudflare account id
 * Not CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID: cf and Wrangler read those names
 * from your shell and .env files and would use this narrow token for deploys
 * too (and fail, or deploy to the wrong account).
 *
 * EMBEDDINGS=test npm run embed -- ... uses the offline test embedder
 * instead (no token, no network to Cloudflare). Its vectors are stored as
 * model test-lexicon-v1, which the real server's searches (bge-m3) ignore.
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { describeTarget } from "../db/migrate.ts";
import { embedProductDescriptions, loadPolicies } from "../db/load-policies.ts";
import { chooseEmbedder } from "./embedder.ts";
import { readPolicies } from "./policy-files.ts";
import { DEDICATED, SHARED, ownerUrlFor } from "./tenant-databases.ts";

const { values } = parseArgs({
  options: { org: { type: "string", multiple: true }, policies: { type: "string", multiple: true } },
});
const orgs = values.org ?? [];
const folders = values.policies ?? [];
if (orgs.length === 0 || orgs.length !== folders.length) {
  console.error("Usage: npm run embed -- --org <company id> --policies company-a [--org <company id> --policies company-b]");
  console.error("Give one --policies folder (under policies/) for each --org. Ask the whoami tool for your company id.");
  process.exit(1);
}
const sharedUrl = ownerUrlFor(SHARED);
if (!sharedUrl) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}

const embedder = chooseEmbedder();
console.log(`Embedding with ${embedder.model}.`);

let failed = false;
for (const [i, orgId] of orgs.entries()) {
  const folder = folders[i];
  try {
    const files = await readPolicies(folder);
    const target = await databaseOf(orgId);
    const url = ownerUrlFor(target);
    if (!url) throw new Error(`company ${orgId} is in ${target.binding}, which has no owner URL in this env file.`);

    const db = new pg.Client({ connectionString: url });
    db.on("error", (err) => console.error("connection error:", err.message));
    await db.connect();
    try {
      console.log(`\nCompany ${orgId}: policies/${folder} -> ${target.binding} (${describeTarget(url)})`);
      const docs = await loadPolicies(db, orgId, files, embedder);
      console.table(docs);
      const products = await embedProductDescriptions(db, orgId, embedder);
      console.log(`  products: ${products} description${products === 1 ? "" : "s"} embedded (the rest already had a ${embedder.model} vector).`);
    } finally {
      await db.end().catch(() => {});
    }
  } catch (err) {
    console.error(`  stopped for company ${orgId}: ${(err as Error).message}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);



/** The company's database: its dedicated one if the tenants table says so, otherwise the shared one. */
async function databaseOf(orgId: string) {
  const catalog = new pg.Client({ connectionString: sharedUrl });
  catalog.on("error", () => {});
  await catalog.connect();
  try {
    // Read with the company set, like every other read (the owner on Neon
    // bypasses row-level security anyway).
    await catalog.query("BEGIN READ ONLY");
    await catalog.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const row = (await catalog.query<{ tier: string; db_binding: string | null }>("SELECT tier, db_binding FROM tenants WHERE org_id = $1", [orgId]))
      .rows[0];
    await catalog.query("COMMIT");
    if (row?.tier !== "dedicated") return SHARED;
    const db = DEDICATED.find((d) => d.binding === row.db_binding);
    if (!db) throw new Error(`company ${orgId} is routed to ${row.db_binding}, which scripts/tenant-databases.ts doesn't list.`);
    return db;
  } finally {
    await catalog.end().catch(() => {});
  }
}
