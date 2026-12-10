import type { Client } from "pg";
import { parsePolicy } from "../embeddings/rules.ts";

/**
 * Storing a policy document: ONE place for the rules, shared by the
 * add_policy_document tool (in the Worker, inside forTenant, as the connector
 * role) and by `npm run embed` (db/load-policies.ts, on your machine, as the
 * owner). Its imports end in .ts because Node runs the script without a
 * bundler.
 *
 * Each function takes a connection that is ALREADY inside a transaction with
 * the company set (forTenant, or withCompany in the script), so row-level
 * security applies and the caller decides where the transaction begins and
 * ends. orgId is always the caller's verified company, never tool input.
 *
 * Replacing a document = delete it (its passages go with it, ON DELETE
 * CASCADE) and insert it again with version + 1, all in the caller's one
 * transaction: a search sees the old version or the new one, never a mix.
 * There is no UPDATE (the connector isn't granted it, migration 0011), so a
 * passage's text and its vector can never drift apart.
 */

export interface PreparedPassage {
  line: number;
  content: string;
  /** sha256 of content, hex: lets an unchanged passage keep its stored vector. */
  hash: string;
}

export interface PreparedDocument {
  documentId: string;
  title: string;
  passages: PreparedPassage[];
}

export interface StoredDocument {
  title: string;
  version: number;
  passages: { line: number; content_hash: string; embedding_model: string; embedding: string }[];
}

/** The same rule as the policy_documents CHECK (migration 0011). */
export const DOCUMENT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A document the format rules refuse: the message says which line and why. */
export class PolicyFormatError extends Error {
  override name = "PolicyFormatError";
}

/** sha256 of a text, in hex (Web Crypto: the same in Node and in the Workers runtime). */
export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Splits a document into one passage per numbered rule (src/embeddings/rules.ts)
 * and hashes each. With `title`, the text needs no "# Title" line.
 */
export async function prepareDocument(documentId: string, text: string, title?: string): Promise<PreparedDocument> {
  if (!DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new PolicyFormatError(`"${documentId}" isn't a valid document id: use lowercase letters, digits and dashes, e.g. credit-terms.`);
  }
  let parsed;
  try {
    parsed = parsePolicy(text, title);
  } catch (err) {
    throw new PolicyFormatError((err as Error).message);
  }
  const passages = await Promise.all(parsed.passages.map(async (p) => ({ ...p, hash: await sha256Hex(p.content) })));
  return { documentId, title: parsed.title, passages };
}

/** The company's current copy of a document, or null. */
export async function storedDocument(db: Client, orgId: string, documentId: string): Promise<StoredDocument | null> {
  const head = await db.query<{ title: string; version: number }>(
    "SELECT title, version FROM policy_documents WHERE org_id = $1 AND document_id = $2",
    [orgId, documentId],
  );
  if (head.rows.length === 0) return null;
  const rows = await db.query<StoredDocument["passages"][number]>(
    `SELECT line, content_hash, embedding_model, embedding::text AS embedding
       FROM policy_passages WHERE org_id = $1 AND document_id = $2`,
    [orgId, documentId],
  );
  return { ...head.rows[0], passages: rows.rows };
}

/** Same title, same rules on the same lines, all embedded with this model: nothing to do. */
export function isUnchanged(stored: StoredDocument | null, doc: PreparedDocument, model: string): boolean {
  return (
    stored !== null &&
    stored.title === doc.title &&
    stored.passages.length === doc.passages.length &&
    doc.passages.every((p) => stored.passages.some((s) => s.line === p.line && s.content_hash === p.hash && s.embedding_model === model))
  );
}

/** The stored vectors this document can reuse, by content hash (only those of the same model). */
export function reusableVectors(stored: StoredDocument | null, model: string): Map<string, string> {
  return new Map((stored?.passages ?? []).filter((s) => s.embedding_model === model).map((s) => [s.content_hash, s.embedding]));
}

/**
 * Replaces the document: delete (cascades to its passages), insert with the
 * next version, insert every passage with its vector. Runs in the caller's
 * transaction. `vectors` maps each passage's hash to its vector in pgvector's
 * text form. Returns the new version.
 */
export async function replaceDocument(
  db: Client,
  orgId: string,
  doc: PreparedDocument,
  vectors: Map<string, string>,
  model: string,
  createdBy: string,
): Promise<number> {
  const previous = await db.query<{ version: number }>(
    "DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2 RETURNING version",
    [orgId, doc.documentId],
  );
  const version = (previous.rows[0]?.version ?? 0) + 1;
  await db.query(
    "INSERT INTO policy_documents (org_id, document_id, title, version, created_by) VALUES ($1, $2, $3, $4, $5)",
    [orgId, doc.documentId, doc.title, version, createdBy],
  );
  const missing = doc.passages.find((p) => !vectors.has(p.hash));
  if (missing) throw new Error(`No vector for line ${missing.line} of ${doc.documentId}.`);
  // All passages in ONE statement (one round trip to the database, not one per rule).
  await db.query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model, content_hash)
     SELECT $1, $2, p.line, p.content, p.embedding::vector, $3, p.hash
       FROM unnest($4::int[], $5::text[], $6::text[], $7::text[]) AS p (line, content, embedding, hash)`,
    [
      orgId,
      doc.documentId,
      model,
      doc.passages.map((p) => p.line),
      doc.passages.map((p) => p.content),
      doc.passages.map((p) => vectors.get(p.hash)),
      doc.passages.map((p) => p.hash),
    ],
  );
  return version;
}
