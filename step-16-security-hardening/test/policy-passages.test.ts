import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { embedProductDescriptions, loadPolicies } from "../db/load-policies";
import { forTenant } from "../src/db/tenant";
import { embed, toSqlVector } from "../src/embeddings/embed";
import { TEST_EMBEDDING_MODEL, testEmbedder } from "../src/embeddings/test-embedder";
import { withOwnerDb } from "./owner-db";
import { seedDemoInto } from "./sales";

/**
 * What `npm run embed` does, with the test embedder: load both companies'
 * policies (and product description vectors), then search as the connector
 * role, under row-level security, the way the search tools will.
 */

const run = crypto.randomUUID().slice(0, 8);
const A = `org_pol_a_${run}`;
const B = `org_pol_b_${run}`;
const embedder = testEmbedder();
const shared = (orgId: string) => ({ orgId, placement: { tier: "shared" as const } });

let loaded: Promise<void> | undefined;
function loadBoth(): Promise<void> {
  return (loaded ??= withOwnerDb(async (db) => {
    await loadPolicies(db, A, env.TEST_POLICIES["company-a"], embedder);
    await loadPolicies(db, B, env.TEST_POLICIES["company-b"], embedder);
  }));
}

/** The nearest passage to a question, as the connector, inside one company's transaction. */
async function nearest(orgId: string, question: string) {
  const [q] = await embed(embedder, [question]);
  const { rows } = await forTenant(
    shared(orgId),
    (db) =>
      db.query<{ org_id: string; document_id: string; line: number; content: string }>(
        `SELECT org_id, document_id, line, content FROM policy_passages
          WHERE org_id = $1 AND embedding_model = $2
          ORDER BY embedding <=> $3::vector LIMIT 1`,
        [orgId, embedder.model, toSqlVector(q)],
      ),
    { readOnly: true },
  );
  return rows[0];
}

describe("loading policies (npm run embed, test embedder)", () => {
  it("stores one passage per rule, cited by the rule's line in the file", async () => {
    await loadBoth();
    const { rows } = await forTenant(
      shared(A),
      (db) => db.query("SELECT document_id, count(*)::int AS n, min(line)::int AS first FROM policy_passages GROUP BY 1 ORDER BY 1"),
      { readOnly: true },
    );
    expect(rows).toEqual([
      { document_id: "credit-terms", n: 5, first: 3 },
      { document_id: "discounts", n: 5, first: 3 },
      { document_id: "returns", n: 5, first: 3 },
    ]);
  });

  it("each company sees only its own passages", async () => {
    await loadBoth();
    for (const [me, them] of [
      [A, B],
      [B, A],
    ]) {
      const { rows } = await forTenant(
        shared(me),
        (db) => db.query("SELECT count(*) FILTER (WHERE org_id = $1)::int AS mine, count(*) FILTER (WHERE org_id <> $1)::int AS others FROM policy_passages", [me]),
        { readOnly: true },
      );
      expect(rows[0].others, `${me} must not see ${them}`).toBe(0);
      expect(rows[0].mine).toBeGreaterThan(0);
    }
  });

  it('"can I give a new customer 15% off" finds each company\'s OWN new-customer discount rule', async () => {
    await loadBoth();
    const question = "Can I give a new customer 15% off?";
    const a = await nearest(A, question);
    const b = await nearest(B, question);
    expect(a).toMatchObject({ org_id: A, document_id: "discounts" });
    expect(b).toMatchObject({ org_id: B, document_id: "discounts" });
    expect(a.content).toMatch(/new customer may receive at most 5%/i);
    expect(b.content).toMatch(/new customer gets no discount/i);
  });

  it("a second run with no changes embeds nothing; an edited rule replaces the document as version 2", async () => {
    await loadBoth();
    const again = await withOwnerDb((db) => loadPolicies(db, A, env.TEST_POLICIES["company-a"], embedder));
    expect(again.every((d) => d.status === "unchanged" && d.embedded === 0)).toBe(true);

    const org = `org_pol_edit_${run}`;
    const doc = { documentId: "returns", text: "# Returns\n\n1. Unopened goods within 30 days.\n2. Opened goods only if faulty.\n" };
    await withOwnerDb((db) => loadPolicies(db, org, [doc], embedder));
    const edited = { ...doc, text: doc.text.replace("30 days", "21 days") };
    const [result] = await withOwnerDb((db) => loadPolicies(db, org, [edited], embedder));
    expect(result).toMatchObject({ status: "loaded", version: 2, passages: 2, embedded: 1 });
  });

  it("embeds the company's product descriptions once, with the model name", async () => {
    const org = `org_pol_prod_${run}`;
    await seedDemoInto(org);
    expect(await withOwnerDb((db) => embedProductDescriptions(db, org, embedder))).toBe(21);
    expect(await withOwnerDb((db) => embedProductDescriptions(db, org, embedder))).toBe(0);
    const { rows } = await withOwnerDb((db) =>
      db.query("SELECT DISTINCT description_embedding_model AS model FROM products WHERE org_id = $1", [org]),
    );
    expect(rows).toEqual([{ model: TEST_EMBEDDING_MODEL }]);
  });
});
