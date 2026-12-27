import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { needsScope } from "../auth/require-scope";
import { confirmationInput, confirmFirst } from "../confirm";
import { requiresRole, type TenantContext } from "../tenant";
import { forTenant } from "../db/tenant";
import { embed, toSqlVector, type Embedder } from "../embeddings/embed";
import {
  DOCUMENT_ID_PATTERN,
  isUnchanged,
  PolicyFormatError,
  prepareDocument,
  replaceDocument,
  reusableVectors,
  storedDocument,
} from "../sales/policy-documents";
import { guardWrite, logFailure, toolError } from "./errors";
import { lineOf } from "./inputs";
import { hasHiddenInLines, oneLine } from "../untrusted";

/** Limits that keep one call small: a document is a policy, not a handbook. */
export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 50;

/**
 * Admin-only: add a policy document, or replace the company's current
 * version of it, so search_sales_policy can find its rules.
 *
 * 1. Check the role (read from D1 on this request) and the format.
 * 2. Read the stored copy; if nothing changed, stop (no new version).
 * 3. Embed the new passages through the AI binding, BEFORE opening the write
 *    transaction (a model call shouldn't hold a database connection).
 * 4. One transaction (forTenant, the company's own database): delete the old
 *    version, its passages with it, and insert the new one (src/sales/policy-documents.ts).
 */
export function registerAddPolicyDocument(server: McpServer, ctx: TenantContext, embedder: Embedder): void {
  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add one of the company's sales policy documents (e.g. discounts, returns, credit terms), or REPLACE the current version of a document with the same document_id, so search_sales_policy can find its rules. " +
        "Only company admins may do this; for anyone else it returns a 403 Forbidden error. " +
        "text must be numbered rules, ONE rule per line ('1. ...', '2. ...'); blank lines and '#' headings are allowed, anything else is refused. Each rule becomes one searchable passage, cited by its line number in text. " +
        `Limits: ${MAX_DOCUMENT_CHARS.toLocaleString("en-US")} characters, ${MAX_RULES} rules, 1,000 characters per rule. ` +
        "Only call this when the user has given you the document's text and clearly asked to save it; replacing removes the old version's rules.",
      inputSchema: z.strictObject({
        document_id: z
          .string()
          .regex(DOCUMENT_ID_PATTERN, { error: "document_id must be lowercase letters, digits and dashes (up to 64), starting with a letter or digit, e.g. 'credit-terms'." })
          .describe("A short id for the document, e.g. 'returns'. Using an existing id replaces that document."),
        title: lineOf("title", 1, 200).describe("The document's title, used in citations, e.g. 'Returns'."),
        text: z
          .string()
          .min(1, { error: "text can't be empty." })
          .max(MAX_DOCUMENT_CHARS, {
            error: `The document is too large: at most ${MAX_DOCUMENT_CHARS.toLocaleString("en-US")} characters. Split it into several documents (e.g. one per topic) and add each one.`,
          })
          .refine((text) => !hasHiddenInLines(text), { error: "text contains control or invisible characters. Send plain text." })
          .describe("The rules, one numbered rule per line."),
        ...confirmationInput,
      }),
      outputSchema: z.object({
        document_id: z.string(),
        title: z.string(),
        version: z.number().int().describe("The document's version now: 1 for a new document, +1 each time it is replaced."),
        passages: z.number().int().describe("How many rules (searchable passages) it has."),
        status: z.enum(["created", "replaced", "unchanged"]),
      }),
      // Replacing removes the previous version's rules (destructive). Sending
      // the same document again changes nothing (idempotent).
      ...needsScope("company:admin"),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guardWrite(ctx, "add_policy_document", "search_sales_policy", async (args, call) => {
      const { document_id, title, text } = args;
      const forbidden = requiresRole(ctx, "admin");
      if (forbidden) return toolError(forbidden);

      let doc;
      try {
        doc = await prepareDocument(document_id, text, title);
      } catch (err) {
        if (err instanceof PolicyFormatError) return toolError(`Nothing was saved. ${err.message}`);
        throw err;
      }
      if (doc.passages.length > MAX_RULES) {
        return toolError(
          `Nothing was saved: the document has ${doc.passages.length} rules, and the limit is ${MAX_RULES}. Split it into several documents (e.g. one per topic) and add each one.`,
        );
      }

      const stored = await forTenant(ctx, (db) => storedDocument(db, ctx.orgId, document_id), { readOnly: true });
      if (isUnchanged(stored, doc, embedder.model)) {
        return result(doc, stored!.version, "unchanged", `${doc.title} (${doc.documentId}) is already saved exactly like this, as version ${stored!.version}. Nothing changed.`);
      }

      // Replacing a document deletes the old rules. A new one destroys nothing,
      // but everyone's assistant will answer from it, so it is asked as well.
      const rules = (n: number) => `${n} rule${n === 1 ? "" : "s"}`;
      const message = stored
        ? `Replace the policy document "${oneLine(stored.title)}" (${document_id}), version ${stored.version} with ${rules(stored.passages.length)}, ` +
          `by "${oneLine(title)}" with ${rules(doc.passages.length)}. The old rules are deleted and no copy is kept.`
        : `Add the policy document "${oneLine(title)}" (${document_id}) with ${rules(doc.passages.length)}. Everyone's assistant in your company will answer from it.`;
      const stop = await confirmFirst(ctx, call, { tool: "add_policy_document", args, message, word: document_id });
      if (stop) return stop;

      // Embed only the rules whose text changed; the rest keep their stored vector.
      const vectors = reusableVectors(stored, embedder.model);
      const missing = doc.passages.filter((p) => !vectors.has(p.hash));
      try {
        const embedded = await embed(embedder, missing.map((p) => p.content));
        missing.forEach((p, i) => vectors.set(p.hash, toSqlVector(embedded[i])));
      } catch (err) {
        logFailure("add_policy_document", err);
        return toolError("The embedding model is unavailable just now, so nothing was saved. Try once more in a moment; if it fails again, tell the user.");
      }

      const version = await forTenant(ctx, (db) => replaceDocument(db, ctx.orgId, doc, vectors, embedder.model, ctx.userId));
      const status = stored ? "replaced" : "created";
      return result(
        doc,
        version,
        status,
        `Saved ${doc.title} (${doc.documentId}) as version ${version}: ${doc.passages.length} rules, searchable now with search_sales_policy.` +
          (stored ? ` It replaced version ${stored.version}.` : ""),
      );
    }),
  );
}

function result(doc: { documentId: string; title: string; passages: unknown[] }, version: number, status: "created" | "replaced" | "unchanged", text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: { document_id: doc.documentId, title: doc.title, version, passages: doc.passages.length, status },
  };
}
