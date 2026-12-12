import type { Client } from "pg";
import { embed, toSqlVector, type Embedder } from "../embeddings/embed.ts";
import { prepareDocument, replaceDocument } from "../sales/policy-documents.ts";
import { nearestPassages, nearestProducts, productsByWords, reciprocalRankFusion, thresholdFor } from "../sales/search.ts";
import type { Hit, PolicyQuestion, ProductQuestion, QuestionSet } from "./retrieval.ts";

/**
 * Runs the retrieval question set against a real database, through the SAME
 * code the tools use: policies stored with replaceDocument (as
 * add_policy_document and npm run embed do), searched with nearestPassages
 * and nearestProducts (as search_sales_policy and find_products do).
 *
 * The caller opens a transaction first and ROLLS IT BACK afterwards, so the
 * eval companies ("eval-company-a", ...) and any product vectors written here
 * never stay in the database. Used by scripts/eval-retrieval.ts and
 * test/retrieval-eval.test.ts.
 */

export interface PolicyFiles {
  [company: string]: { documentId: string; text: string }[];
}

export interface ProductRun {
  question: ProductQuestion;
  /** Search by meaning, as find_products returns it (at or above the threshold). */
  meaning: string[];
  /** Search by words (Postgres full text). */
  words: string[];
  /** Both, merged by reciprocal rank fusion. */
  hybrid: string[];
}

export interface EvalRun {
  model: string;
  threshold: number;
  policies: { question: PolicyQuestion; top: Hit[] }[];
  products: ProductRun[];
}

const evalOrg = (company: string) => `eval-${company}`;

async function asCompany(db: Client, orgId: string): Promise<void> {
  await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

export async function runRetrievalEval(
  db: Client,
  embedder: Embedder,
  set: QuestionSet,
  policies: PolicyFiles,
  /** The company whose catalog the product questions search (e.g. 'demo'). */
  catalogOrg: string,
): Promise<EvalRun> {
  const threshold = thresholdFor(embedder.model);

  // 1. Every company's documents, split and embedded (each distinct text once).
  const companies = [...new Set(set.policies.map((q) => q.company))];
  const docs = Object.fromEntries(
    await Promise.all(
      companies.map(async (c) => {
        const files = policies[c];
        if (!files) throw new Error(`No policy files for ${c}.`);
        return [c, await Promise.all(files.map((f) => prepareDocument(f.documentId, f.text)))] as const;
      }),
    ),
  );
  const passageTexts = [...new Set(Object.values(docs).flatMap((ds) => ds.flatMap((d) => d.passages.map((p) => p.content))))];
  const questionTexts = [...new Set([...set.policies, ...set.products].map((q) => q.question))];
  const [passageVectors, questionVectors] = [await embed(embedder, passageTexts), await embed(embedder, questionTexts)];
  const vectorOf = new Map(passageTexts.map((t, i) => [t, toSqlVector(passageVectors[i])]));
  const questionVector = new Map(questionTexts.map((t, i) => [t, questionVectors[i]]));

  // 2. Store them for the eval companies, with the tools' own code.
  for (const c of companies) {
    await asCompany(db, evalOrg(c));
    for (const d of docs[c]) {
      const vectors = new Map(d.passages.map((p) => [p.hash, vectorOf.get(p.content)!]));
      await replaceDocument(db, evalOrg(c), d, vectors, embedder.model, "eval:retrieval");
    }
  }

  // 3. Ask each policy question as its company.
  const policyRuns = [];
  for (const q of set.policies) {
    await asCompany(db, evalOrg(q.company));
    const top = await nearestPassages(db, evalOrg(q.company), embedder.model, questionVector.get(q.question)!, 3);
    policyRuns.push({ question: q, top: top.map(({ document_id, line, similarity }) => ({ document_id, line, similarity })) });
  }

  // 4. Products: give the catalog this model's description vectors (rolled
  //    back with everything else), then search by meaning, by words and both.
  const productRuns: ProductRun[] = [];
  if (set.products.length) {
    await asCompany(db, catalogOrg);
    const { rows } = await db.query<{ product_id: number; description: string }>(
      "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
      [catalogOrg],
    );
    const vectors = await embed(embedder, rows.map((r) => r.description));
    await db.query(
      `UPDATE products p SET description_embedding = u.embedding::vector, description_embedding_model = $2
         FROM unnest($3::int[], $4::text[]) AS u (product_id, embedding)
        WHERE p.org_id = $1 AND p.product_id = u.product_id`,
      [catalogOrg, embedder.model, rows.map((r) => r.product_id), vectors.map(toSqlVector)],
    );
    for (const q of set.products) {
      const meaning = (await nearestProducts(db, catalogOrg, embedder.model, questionVector.get(q.question)!, 10))
        .filter((p) => p.similarity >= threshold)
        .map((p) => p.name);
      const words = await productsByWords(db, catalogOrg, q.question, 10);
      productRuns.push({ question: q, meaning, words, hybrid: reciprocalRankFusion([meaning, words]) });
    }
  }

  return { model: embedder.model, threshold, policies: policyRuns, products: productRuns };
}
