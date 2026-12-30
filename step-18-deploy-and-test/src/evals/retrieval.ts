/**
 * Scoring the retrieval question set (evals/retrieval.json). Pure: it gets
 * each question's search results from the caller, so scripts/eval-retrieval.ts
 * (real model, your dev branch) and test/retrieval-eval.test.ts (test
 * embedder, CI) score exactly alike. Both get their results from the same
 * search SQL the tools use (src/sales/search.ts).
 *
 * The two numbers:
 * - found: of the questions the policies answer, how many have the expected
 *   rule among the top three passages the tool would return (at or above the
 *   threshold).
 * - abstained: of the off-topic questions, how many return nothing (the
 *   tool abstains).
 */

export interface PolicyQuestion {
  company: string;
  question: string;
  expect: { document_id: string; line: number } | "abstain";
}

export interface ProductQuestion {
  company: string;
  question: string;
  /** The product name that should be among the top three. */
  expect: string;
}

export interface QuestionSet {
  policies: PolicyQuestion[];
  products: ProductQuestion[];
}

/** One search result, as nearestPassages returns it (before the threshold). */
export interface Hit {
  document_id: string;
  line: number;
  similarity: number;
}

export interface PolicyResult {
  question: PolicyQuestion;
  /** The top three, before the threshold, so a table can show how close they came. */
  top: Hit[];
  pass: boolean;
}

export interface Score {
  found: number;
  answerable: number;
  abstained: number;
  offTopic: number;
}

/** What the tool returns: the top three at or above the threshold. */
export function returned(top: Hit[], threshold: number): Hit[] {
  return top.filter((h) => h.similarity >= threshold);
}

export function policyPasses(q: PolicyQuestion, top: Hit[], threshold: number): boolean {
  const kept = returned(top, threshold);
  if (q.expect === "abstain") return kept.length === 0;
  const { document_id, line } = q.expect;
  return kept.some((h) => h.document_id === document_id && h.line === line);
}

export function scorePolicies(results: { question: PolicyQuestion; top: Hit[] }[], threshold: number): Score {
  const answerable = results.filter((r) => r.question.expect !== "abstain");
  const offTopic = results.filter((r) => r.question.expect === "abstain");
  return {
    found: answerable.filter((r) => policyPasses(r.question, r.top, threshold)).length,
    answerable: answerable.length,
    abstained: offTopic.filter((r) => policyPasses(r.question, r.top, threshold)).length,
    offTopic: offTopic.length,
  };
}

/**
 * Tries every threshold from 0.20 to 0.90 and returns the range that scores
 * best (found + abstained). Use the middle of the range: it leaves the most
 * room on both sides for questions the set doesn't have yet.
 */
export function bestThresholds(results: { question: PolicyQuestion; top: Hit[] }[]): { from: number; to: number; score: Score } {
  let best: { from: number; to: number; score: Score } | undefined;
  for (let t = 20; t <= 90; t++) {
    const threshold = t / 100;
    const score = scorePolicies(results, threshold);
    const total = score.found + score.abstained;
    const bestTotal = best ? best.score.found + best.score.abstained : -1;
    if (total > bestTotal) best = { from: threshold, to: threshold, score };
    else if (total === bestTotal && best && Math.abs(best.to + 0.01 - threshold) < 1e-9) best.to = threshold;
  }
  return best!;
}

/** Found in the top three, for product questions: names, best first. */
export function productFound(q: ProductQuestion, names: string[]): boolean {
  return names.slice(0, 3).includes(q.expect);
}
