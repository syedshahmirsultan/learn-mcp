/**
 * Loads a company's policy documents (passages and embeddings) and embeds its
 * product descriptions. Used by scripts/embed.ts on your machine, as the
 * OWNER role, and by the tests with the test embedder. Never by the Worker.
 *
 * The storing itself is src/sales/policy-documents.ts, the same code the
 * add_policy_document tool uses, so a document loaded here and one added
 * through the tool are stored exactly alike.
 *
 * Every read and write is inside one transaction with the company set by
 * set_config('app.tenant_id', $1, true), exactly like the Worker's forTenant:
 * row-level security is FORCED on these tables, so the rows must pass the
 * policy's WITH CHECK even when the owner writes them.
 */
import type { Client } from "pg";
import { embed, toSqlVector, type Embedder } from "../src/embeddings/embed.ts";
import {
  isUnchanged,
  prepareDocument,
  replaceDocument,
  reusableVectors,
  storedDocument,
} from "../src/sales/policy-documents.ts";

export interface PolicyFile {
  /** The file name without .md, e.g. "returns": the document id answers cite. */
  documentId: string;
  text: string;
}

export interface DocumentResult {
  documentId: string;
  status: "loaded" | "unchanged";
  version: number;
  passages: number;
  /** Passages sent to the model this run (the rest reused a stored vector). */
  embedded: number;
}

/** Runs fn in one transaction with the company set, as forTenant does for the Worker. */
export async function withCompany<T>(db: Client, orgId: string, fn: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn();
    await db.query("COMMIT");
    return result;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

export async function loadPolicies(
  db: Client,
  orgId: string,
  files: PolicyFile[],
  embedder: Embedder,
  createdBy = "npm run embed",
): Promise<DocumentResult[]> {
  // Check every file before touching the database, so a typo in one file
  // stops the run with nothing half-loaded.
  const docs = await Promise.all(
    files.map(async (f) => {
      try {
        return await prepareDocument(f.documentId, f.text);
      } catch (err) {
        throw new Error(`${f.documentId}.md: ${(err as Error).message}`);
      }
    }),
  );

  const results: DocumentResult[] = [];
  for (const doc of docs) {
    // 1. What is stored now (this company only).
    const stored = await withCompany(db, orgId, () => storedDocument(db, orgId, doc.documentId));
    if (isUnchanged(stored, doc, embedder.model)) {
      results.push({ documentId: doc.documentId, status: "unchanged", version: stored!.version, passages: doc.passages.length, embedded: 0 });
      continue;
    }
    // 2. Embed only passages with no stored vector of this model, outside any
    //    transaction (a model call can take seconds).
    const vectors = reusableVectors(stored, embedder.model);
    const missing = doc.passages.filter((p) => !vectors.has(p.hash));
    const embedded = await embed(embedder, missing.map((p) => p.content));
    missing.forEach((p, i) => vectors.set(p.hash, toSqlVector(embedded[i])));
    // 3. Replace the document in one transaction.
    const version = await withCompany(db, orgId, () => replaceDocument(db, orgId, doc, vectors, embedder.model, createdBy));
    results.push({ documentId: doc.documentId, status: "loaded", version, passages: doc.passages.length, embedded: missing.length });
  }
  return results;
}

/**
 * Embeds the company's product descriptions that have no vector of this
 * model yet. Products with the same sentence share one model call.
 * Returns how many products got a new vector.
 */
export async function embedProductDescriptions(db: Client, orgId: string, embedder: Embedder): Promise<number> {
  const { rows } = await withCompany(db, orgId, () =>
    db.query<{ product_id: number; description: string }>(
      `SELECT product_id, description FROM products
        WHERE org_id = $1 AND description IS NOT NULL
          AND (description_embedding IS NULL OR description_embedding_model IS DISTINCT FROM $2)
        ORDER BY product_id`,
      [orgId, embedder.model],
    ),
  );
  if (rows.length === 0) return 0;
  const texts = [...new Set(rows.map((r) => r.description))];
  const vectors = await embed(embedder, texts);
  const byText = new Map(texts.map((t, i) => [t, toSqlVector(vectors[i])]));
  // Every product in ONE statement (one round trip, not one per product).
  await withCompany(db, orgId, () =>
    db.query(
      `UPDATE products p SET description_embedding = u.embedding::vector, description_embedding_model = $2
         FROM unnest($3::int[], $4::text[]) AS u (product_id, embedding)
        WHERE p.org_id = $1 AND p.product_id = u.product_id`,
      [orgId, embedder.model, rows.map((r) => r.product_id), rows.map((r) => byText.get(r.description))],
    ),
  );
  return rows.length;
}
