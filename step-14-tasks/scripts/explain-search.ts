/**
 * npm run db:explain                      (your dev branch, .env.dev)
 * npm run db:explain -- --bulk 20000      (also: with 20,000 extra passages)
 *
 * Shows how Postgres runs search_sales_policy's query (NEAREST_PASSAGES_SQL,
 * the exact text the tool sends): EXPLAIN (ANALYZE, BUFFERS) as the connector
 * role stockroom_app, inside a transaction with the company set, exactly as
 * a tool call runs. Each case is shown with the HNSW index (migration 0012)
 * and without it, so you can see whether the planner uses it and what it
 * saves.
 *
 * --bulk N adds N made-up passages (random vectors) for the searched company
 * and N for another company, to see where the index starts to matter.
 *
 * Nothing is kept: the policies, the bulk rows and any dropped index are all
 * inside one transaction that is ROLLED BACK. With .env.workers-ai the
 * question is embedded with bge-m3; otherwise with the test embedder (the
 * plan is the same, only the numbers differ).
 */
import { parseArgs } from "node:util";
import pg from "pg";
import { embed, toSqlVector } from "../src/embeddings/embed.ts";
import { testEmbedder } from "../src/embeddings/test-embedder.ts";
import { prepareDocument, replaceDocument } from "../src/sales/policy-documents.ts";
import { NEAREST_PASSAGES_SQL } from "../src/sales/search.ts";
import { chooseEmbedder } from "./embedder.ts";
import { readPolicies } from "./policy-files.ts";

const { values } = parseArgs({ options: { bulk: { type: "string", default: "0" } } });
const bulk = Number(values.bulk);
if (!Number.isInteger(bulk) || bulk < 0 || bulk > 50_000) {
  console.error("--bulk must be a whole number from 0 to 50000.");
  process.exit(1);
}
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
const embedder = process.env.WORKERS_AI_API_TOKEN ? chooseEmbedder() : testEmbedder();
const ORG = "explain-company-a";
const OTHER = "explain-company-b";
const QUESTION = "Can I give a new customer 15% off?";

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();

const explain = async (label: string, question: number[]) => {
  await db.query("SAVEPOINT as_app");
  // As the tool runs: the connector role (no BYPASSRLS), the company set.
  await db.query("SET LOCAL ROLE stockroom_app");
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [ORG]);
  const { rows } = await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS, COSTS) ${NEAREST_PASSAGES_SQL}`, [
    ORG,
    embedder.model,
    toSqlVector(question),
    3,
  ]);
  await db.query("ROLLBACK TO SAVEPOINT as_app");
  // The question's 1,024 numbers would fill the screen: show a placeholder.
  const plan = rows.map((r) => r["QUERY PLAN"].replace(/'\[[-0-9.,e]+\]'::vector/g, "<question vector>"));
  const scan = plan.find((l) => /Index Scan using \w+|Seq Scan on policy_passages|Bitmap Heap Scan on policy_passages/.test(l)) ?? "?";
  const time = plan.find((l) => l.startsWith("Execution Time")) ?? "";
  console.log(`\n=== ${label}\n    -> ${scan.trim().replace(/\s+\(cost.*$/, "")}; ${time}`);
  for (const line of plan) console.log(`    ${line}`);
};

try {
  await db.query("BEGIN");
  // Lets this owner connection act as the connector role for the EXPLAINs.
  // Inside the transaction, so it is rolled back with everything else.
  await db.query("GRANT stockroom_app TO CURRENT_USER");
  const [question] = await embed(embedder, [QUESTION]);

  // Company A's real policies, as add_policy_document stores them.
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [ORG]);
  const files = await readPolicies("company-a");
  const docs = await Promise.all(files.map((f) => prepareDocument(f.documentId, f.text)));
  const texts = docs.flatMap((d) => d.passages.map((p) => p.content));
  const vectors = await embed(embedder, texts);
  const byText = new Map(texts.map((t, i) => [t, toSqlVector(vectors[i])]));
  for (const d of docs) {
    await replaceDocument(db, ORG, d, new Map(d.passages.map((p) => [p.hash, byText.get(p.content)!])), embedder.model, "db:explain");
  }

  if (bulk > 0) {
    // Made-up passages: random unit-ish vectors, for this company and another.
    // Built without the index first (much faster), then the index is rebuilt.
    console.log(`Adding ${bulk} made-up passages for each of two companies...`);
    await db.query("DROP INDEX IF EXISTS policy_passages_embedding_hnsw");
    for (const org of [ORG, OTHER]) {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      await db.query(
        `INSERT INTO policy_documents (org_id, document_id, title, version, created_by) VALUES ($1, 'bulk', 'Bulk', 1, 'db:explain')`,
        [org],
      );
      await db.query(
        `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model, content_hash)
         SELECT $1, 'bulk', g, 'Made-up rule ' || g,
                ARRAY(SELECT random() - 0.5 FROM generate_series(1, 1024) WHERE g IS NOT NULL)::real[]::vector,
                $2, encode(sha256(('bulk ' || g)::bytea), 'hex')
           FROM generate_series(1, $3) AS g`,
        [org, embedder.model, bulk],
      );
    }
    const started = Date.now();
    await db.query("SET LOCAL maintenance_work_mem = '256MB'");
    await db.query("CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops)");
    console.log(`HNSW index built over ${2 * bulk + texts.length} passages in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    await db.query("ANALYZE policy_passages");

    // Storage: the table with its TOAST part (a 1,024-number vector is about
    // 4 KB, so Postgres stores it out of line), and each index.
    const { rows: sizes } = await db.query<{ part: string; bytes: string }>(
      `SELECT 'table (rows + TOAST)' AS part, pg_table_size('policy_passages') AS bytes
       UNION ALL SELECT indexrelid::regclass::text, pg_relation_size(indexrelid)
         FROM pg_index WHERE indrelid = 'policy_passages'::regclass`,
    );
    const rowsNow = 2 * bulk + texts.length;
    console.log(`Storage for ${rowsNow} passages:`);
    for (const s of sizes) {
      console.log(`  ${s.part.padEnd(36)} ${(Number(s.bytes) / 1e6).toFixed(1).padStart(7)} MB   ${((Number(s.bytes) / rowsNow) / 1024).toFixed(2)} KB per passage`);
    }
  }

  const { rows: idx } = await db.query("SELECT 1 FROM pg_indexes WHERE indexname = 'policy_passages_embedding_hnsw'");
  const size = `${texts.length + bulk} passages for the company${bulk ? ` (${2 * bulk + texts.length} in the table)` : ""}`;
  if (idx.length) {
    await explain(`${size}, HNSW index present, planner's choice`, question);
    await db.query("SAVEPOINT no_seq");
    await db.query("SET LOCAL enable_seqscan = off");
    await explain(`${size}, sequential scans discouraged (proves the index can serve this query)`, question);
    await db.query("ROLLBACK TO SAVEPOINT no_seq");
    await db.query("SAVEPOINT no_index");
    await db.query("DROP INDEX policy_passages_embedding_hnsw");
    await explain(`${size}, without the HNSW index (exact scan)`, question);
    await db.query("ROLLBACK TO SAVEPOINT no_index");
  } else {
    await explain(`${size}, no HNSW index (migration 0012 not applied yet)`, question);
  }
} finally {
  await db.query("ROLLBACK").catch(() => {});
  await db.end().catch(() => {});
}
