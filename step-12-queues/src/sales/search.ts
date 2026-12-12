import type { Client } from "pg";
// .ts in the imports: scripts/eval-retrieval.ts runs this file in Node too.
import { BGE_M3, toSqlVector } from "../embeddings/embed.ts";
import { TEST_EMBEDDING_MODEL } from "../embeddings/test-embedder.ts";

/**
 * The SQL behind search_sales_policy and find_products: SEARCH BY MEANING.
 *
 * The tool embeds the question first (outside any transaction: a model call
 * can take a second, and a database connection shouldn't wait for it), then
 * runs these queries inside forTenant, so row-level security applies on top
 * of the org_id filter written here. The company comes from the verified
 * token, never from tool input.
 *
 * Distance and similarity: `<=>` is pgvector's COSINE DISTANCE, 0 for two
 * vectors pointing the same way, up to 2 for opposite ones. We report
 * similarity = 1 - distance (1 = same meaning, 0 = unrelated), which is
 * easier to read and to compare with a threshold.
 *
 * Only rows of the SAME model as the question are compared
 * (embedding_model = $2): vectors from two models live on different "maps"
 * and their distance means nothing.
 */

/**
 * The lowest similarity that counts as an answer, per model. Below it, the
 * tool abstains: "the policies don't cover this", instead of returning the
 * least-bad passage as if it answered the question.
 * - bge-m3: 0.55, the middle of the best range npm run eval:retrieval found
 *   (0.53 to 0.57: all 10 answerable questions found, both off-topic ones
 *   abstain; at 0.50 "How do I reset my email password?" got an answer at
 *   0.52). Re-run the eval when the policies or the questions change.
 * - test-lexicon-v1 (tests only): it scores by shared words, so its scale is
 *   different. 0.22 is the middle of its best range in npm run eval:retrieval
 *   (0.20 to 0.24: 8 of 10 found, both off-topic questions abstain).
 */
export const THRESHOLDS: Record<string, number> = {
  [BGE_M3]: 0.55,
  [TEST_EMBEDDING_MODEL]: 0.22,
};

export function thresholdFor(model: string): number {
  return THRESHOLDS[model] ?? THRESHOLDS[BGE_M3];
}

/** Similarities to 3 decimals: more digits only suggest a precision the model doesn't have. */
const round = (x: number) => Math.round(x * 1000) / 1000;

export interface PassageHit {
  document_id: string;
  title: string;
  line: number;
  text: string;
  similarity: number;
  /** Ready to quote, e.g. "Discounts, line 6". */
  citation: string;
}

/**
 * The exact query search_sales_policy runs (exported so npm run db:explain
 * can EXPLAIN it). The inner query orders by distance ALONE: that is the only
 * shape the HNSW index (migration 0012) can serve, so a tie-break such as
 * "document_id, line" lives in the outer query, which sorts just the few
 * rows the inner one returns.
 */
export const NEAREST_PASSAGES_SQL = `
  SELECT n.document_id, d.title, n.line, n.text, n.similarity
    FROM (SELECT p.org_id, p.document_id, p.line, p.content AS text,
                 (1 - (p.embedding <=> $3::vector))::float8 AS similarity
            FROM policy_passages p
           WHERE p.org_id = $1 AND p.embedding_model = $2
           ORDER BY p.embedding <=> $3::vector
           LIMIT $4) n
    JOIN policy_documents d ON d.org_id = n.org_id AND d.document_id = n.document_id
   ORDER BY n.similarity DESC, n.document_id, n.line`;

export async function nearestPassages(db: Client, orgId: string, model: string, question: number[], limit: number): Promise<PassageHit[]> {
  const { rows } = await db.query<Omit<PassageHit, "citation">>(NEAREST_PASSAGES_SQL, [orgId, model, toSqlVector(question), limit]);
  return rows.map((r) => ({ ...r, similarity: round(r.similarity), citation: `${r.title}, line ${r.line}` }));
}

/** How many passages of this model the company has: 0 means `npm run embed` hasn't been run for it. */
export async function passageCount(db: Client, orgId: string, model: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM policy_passages WHERE org_id = $1 AND embedding_model = $2",
    [orgId, model],
  );
  return rows[0].n;
}

export interface ProductHit {
  name: string;
  category: string;
  description: string;
  list_price: number;
  similarity: number;
}

/** The exact query find_products runs for its "by meaning" half (same index-friendly shape). */
export const NEAREST_PRODUCTS_SQL = `
  SELECT n.name, c.name AS category, n.description, n.list_price, n.similarity
    FROM (SELECT p.org_id, p.category_id, p.name, p.description, p.list_price::float8 AS list_price,
                 (1 - (p.description_embedding <=> $3::vector))::float8 AS similarity
            FROM products p
           WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL AND p.description_embedding_model = $2
           ORDER BY p.description_embedding <=> $3::vector
           LIMIT $4) n
    JOIN categories c ON c.org_id = n.org_id AND c.category_id = n.category_id
   ORDER BY n.similarity DESC, n.name`;

export async function nearestProducts(db: Client, orgId: string, model: string, query: number[], limit: number): Promise<ProductHit[]> {
  const { rows } = await db.query<ProductHit>(NEAREST_PRODUCTS_SQL, [orgId, model, toSqlVector(query), limit]);
  return rows.map((r) => ({ ...r, similarity: round(r.similarity) }));
}

/** How many of the company's products have a description vector of this model. */
export async function embeddedProductCount(db: Client, orgId: string, model: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM products WHERE org_id = $1 AND description_embedding IS NOT NULL AND description_embedding_model = $2",
    [orgId, model],
  );
  return rows[0].n;
}

/**
 * SEARCH BY WORDS, for comparison with search by meaning (the eval in
 * scripts/eval-retrieval.ts). Postgres full-text search over the product's
 * name and description with the 'english' dictionary: it drops words like
 * "the" and "of" (which would match every product), while codes like A5,
 * USB-C or 6-way stay whole. Any of the query's remaining words may match
 * (OR), ranked by ts_rank. Returns names only.
 */
export async function productsByWords(db: Client, orgId: string, query: string, limit: number): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `WITH q AS (
       SELECT nullif(replace(plainto_tsquery('english', $2)::text, '&', '|'), '')::tsquery AS query
     )
     SELECT p.name
       FROM products p, q
      WHERE p.org_id = $1 AND q.query IS NOT NULL
        AND to_tsvector('english', p.name || ' ' || coalesce(p.description, '')) @@ q.query
      ORDER BY ts_rank(to_tsvector('english', p.name || ' ' || coalesce(p.description, '')), q.query) DESC, p.name
      LIMIT $3`,
    [orgId, query, limit],
  );
  return rows.map((r) => r.name);
}

/**
 * RECIPROCAL RANK FUSION: merges ranked lists (e.g. by meaning and by words)
 * into one. Each item scores 1 / (k + rank) in every list it appears in, and
 * the scores add up, so an item near the top of either list rises. k = 60 is
 * the usual constant: it keeps one list's first place from drowning the rest.
 */
export function reciprocalRankFusion(lists: string[][], k = 60): string[] {
  const score = new Map<string, number>();
  for (const list of lists) list.forEach((item, i) => score.set(item, (score.get(item) ?? 0) + 1 / (k + i + 1)));
  return [...score.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([item]) => item);
}

export interface HybridProductHit extends Omit<ProductHit, "similarity" | "description"> {
  /** null for a product without a description (it can still match by name). */
  description: string | null;
  /** Closeness in meaning, 0 to 1; null if the product has no vector of this model yet. */
  similarity: number | null;
  matched_by: "meaning" | "words" | "both";
}

/**
 * HYBRID product search, used by find_products: by meaning (at or above the
 * threshold) AND by words, merged by reciprocal rank fusion. The question set
 * showed why: with bge-m3, meaning alone missed "price of the A5" (a code
 * has little meaning to embed), words alone found all three product-code
 * questions, and the merge kept both strengths (evals, NOTES.md).
 */
export async function hybridProducts(
  db: Client,
  orgId: string,
  model: string,
  query: number[],
  text: string,
  limit: number,
  threshold: number,
): Promise<HybridProductHit[]> {
  const meaning = (await nearestProducts(db, orgId, model, query, limit * 2)).filter((p) => p.similarity >= threshold);
  const words = await productsByWords(db, orgId, text, limit * 2);
  const names = reciprocalRankFusion([meaning.map((p) => p.name), words]).slice(0, limit);
  if (names.length === 0) return [];
  const { rows } = await db.query<Omit<HybridProductHit, "matched_by">>(
    `SELECT p.name, c.name AS category, p.description, p.list_price::float8 AS list_price,
            CASE WHEN p.description_embedding_model = $3
                 THEN (1 - (p.description_embedding <=> $4::vector))::float8 END AS similarity
       FROM products p
       JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
      WHERE p.org_id = $1 AND p.name = ANY($2::text[])`,
    [orgId, names, model, toSqlVector(query)],
  );
  const byName = new Map(rows.map((r) => [r.name, r]));
  const inMeaning = new Set(meaning.map((p) => p.name));
  const inWords = new Set(words);
  return names
    .filter((n) => byName.has(n))
    .map((n) => {
      const r = byName.get(n)!;
      const matched_by = inMeaning.has(n) && inWords.has(n) ? "both" : inMeaning.has(n) ? "meaning" : "words";
      return { ...r, similarity: r.similarity === null ? null : round(r.similarity), matched_by };
    });
}
