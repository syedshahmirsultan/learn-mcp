import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { scorePolicies, type QuestionSet } from "../src/evals/retrieval";
import { runRetrievalEval } from "../src/evals/run-retrieval";
import { testEmbedder } from "../src/embeddings/test-embedder";
import { withOwnerDb } from "./owner-db";
import { seedDemoInto } from "./sales";

/**
 * THE RETRIEVAL QUESTION SET IN CI: npm run eval:retrieval with the test
 * embedder (no network, no Cloudflare login), failing if either number drops
 * below the recorded baseline (evals/retrieval-baseline.json). Same runner,
 * same search SQL as the tools; everything happens in one transaction that
 * is rolled back.
 */
describe("retrieval question set (test embedder)", () => {
  it("finds at least the baseline in the top three and abstains on every off-topic question", async () => {
    const set = env.TEST_EVALS.questions as QuestionSet;
    const baseline = env.TEST_EVALS.baseline["test-lexicon-v1"];
    expect(set.policies).toHaveLength(12);

    // The product questions search a demo catalog of the test run's own.
    const catalog = `eval_catalog_${crypto.randomUUID().slice(0, 8)}`;
    await seedDemoInto(catalog);
    const run = await withOwnerDb(async (db) => {
      await db.query("BEGIN");
      try {
        return await runRetrievalEval(db, testEmbedder(), set, env.TEST_POLICIES, catalog);
      } finally {
        await db.query("ROLLBACK");
      }
    });

    const score = scorePolicies(run.policies, run.threshold);
    expect(score.answerable).toBe(10);
    expect(score.offTopic).toBe(2);
    expect(score.found, "found in the top three dropped below the baseline").toBeGreaterThanOrEqual(baseline.found);
    expect(score.abstained, "correct abstentions dropped below the baseline").toBeGreaterThanOrEqual(baseline.abstained);
  }, 300_000);
});
