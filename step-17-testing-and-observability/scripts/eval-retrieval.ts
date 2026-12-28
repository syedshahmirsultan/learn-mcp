/**
 * npm run eval:retrieval   (your dev branch, .env.dev; bge-m3 with .env.workers-ai)
 *
 * Scores the retrieval question set (evals/retrieval.json):
 * - found in the top three: questions the policies answer whose expected
 *   rule (document, line) the search returns;
 * - correct abstentions: off-topic questions for which it returns nothing;
 * - for the product-code questions: found in the top three by meaning, by
 *   words, and by both merged (hybrid).
 *
 * It also tries every threshold and prints the range that scores best, to
 * tune THRESHOLDS in src/sales/search.ts.
 *
 * Nothing is kept: it loads policies/company-a and company-b as the made-up
 * companies eval-company-a and eval-company-b inside ONE transaction, asks
 * the questions with the tools' own search code, and rolls it all back.
 *
 * EMBEDDINGS=test (PowerShell: $env:EMBEDDINGS="test") uses the offline test
 * embedder; CI runs that through test/retrieval-eval.test.ts.
 */
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { bestThresholds, policyPasses, productFound, returned, scorePolicies, type QuestionSet } from "../src/evals/retrieval.ts";
import { runRetrievalEval, type EvalRun } from "../src/evals/run-retrieval.ts";
import { chooseEmbedder } from "./embedder.ts";
import { readPolicies } from "./policy-files.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const set = JSON.parse(await readFile(join(root, "evals", "retrieval.json"), "utf8")) as QuestionSet;
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error("MIGRATION_DATABASE_URL is not set (see .env.example).");
  process.exit(1);
}
const embedder = chooseEmbedder();
const companies = [...new Set(set.policies.map((q) => q.company))];
const policies = Object.fromEntries(await Promise.all(companies.map(async (c) => [c, await readPolicies(c)] as const)));

const db = new pg.Client({ connectionString: url });
db.on("error", (err) => console.error("connection error:", err.message));
await db.connect();
let run: EvalRun;
try {
  await db.query("BEGIN");
  run = await runRetrievalEval(db, embedder, set, policies, "demo");
} finally {
  // Always: nothing from the eval stays in the database.
  await db.query("ROLLBACK").catch(() => {});
  await db.end().catch(() => {});
}

const show = (h: { document_id: string; line: number; similarity: number }) => `${h.document_id}:${h.line} (${h.similarity.toFixed(3)})`;
console.log(`\nModel ${run.model}, threshold ${run.threshold}\n`);
console.table(
  run.policies.map((r) => ({
    company: r.question.company,
    question: r.question.question.slice(0, 60),
    expected: r.question.expect === "abstain" ? "abstain" : `${r.question.expect.document_id}:${r.question.expect.line}`,
    "top 3 (similarity)": r.top.map(show).join("  "),
    returned: returned(r.top, run.threshold).length,
    pass: policyPasses(r.question, r.top, run.threshold) ? "yes" : "NO",
  })),
);
const score = scorePolicies(run.policies, run.threshold);
console.log(`Found in the top three: ${score.found}/${score.answerable}`);
console.log(`Correct abstentions:    ${score.abstained}/${score.offTopic}`);

const best = bestThresholds(run.policies);
console.log(
  `\nBest thresholds for ${run.model}: ${best.from.toFixed(2)} to ${best.to.toFixed(2)} ` +
    `(found ${best.score.found}/${best.score.answerable}, abstained ${best.score.abstained}/${best.score.offTopic}). ` +
    `Pick the middle, ${((best.from + best.to) / 2).toFixed(2)}, for THRESHOLDS in src/sales/search.ts.`,
);

if (run.products.length) {
  console.log("\nProduct-code questions: found in the top three");
  console.table(
    run.products.map((p) => ({
      question: p.question.question,
      expected: p.question.expect,
      "by meaning": productFound(p.question, p.meaning) ? "yes" : `no (${p.meaning.slice(0, 2).join(", ") || "nothing"})`,
      "by words": productFound(p.question, p.words) ? "yes" : `no (${p.words.slice(0, 2).join(", ") || "nothing"})`,
      hybrid: productFound(p.question, p.hybrid) ? "yes" : "no",
    })),
  );
  const count = (pick: (p: EvalRun["products"][number]) => string[]) => run.products.filter((p) => productFound(p.question, pick(p))).length;
  const n = run.products.length;
  console.log(`By meaning ${count((p) => p.meaning)}/${n}, by words ${count((p) => p.words)}/${n}, hybrid ${count((p) => p.hybrid)}/${n}.`);
}
