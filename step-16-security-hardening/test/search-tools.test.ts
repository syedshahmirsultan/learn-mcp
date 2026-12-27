import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { embedProductDescriptions, loadPolicies } from "../db/load-policies";
import { splitRules } from "../src/embeddings/rules";
import { TEST_EMBEDDING_MODEL, testEmbedder } from "../src/embeddings/test-embedder";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callTool } from "./rpc";
import { seedDemoInto } from "./sales";

/**
 * search_sales_policy and find_products, over MCP, for two shared-tier
 * companies loaded like `npm run embed` does (with the test embedder:
 * EMBEDDINGS=test in vitest.config.ts). test/tenancy/every-tool.test.ts
 * covers a shared company against a dedicated one.
 */

interface Loaded {
  a: TestUser;
  b: TestUser;
  /** A third company with sales data but no policies or vectors loaded. */
  empty: TestUser;
}

let setup: Promise<Loaded> | undefined;
const loaded = () =>
  (setup ??= (async () => {
    const [a, b, empty] = await Promise.all([signUpTestUser("Search A"), signUpTestUser("Search B"), signUpTestUser("Search empty")]);
    await Promise.all([seedDemoInto(a.orgId), seedDemoInto(b.orgId), seedDemoInto(empty.orgId)]);
    await withOwnerDb(async (db) => {
      for (const [user, folder] of [
        [a, "company-a"],
        [b, "company-b"],
      ] as const) {
        await loadPolicies(db, user.orgId, env.TEST_POLICIES[folder], testEmbedder());
        await embedProductDescriptions(db, user.orgId, testEmbedder());
      }
      // B also has a product only B sells, so a leak to A would be visible.
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
      await db.query(
        `INSERT INTO products (org_id, category_id, name, list_price, description)
         SELECT $1, min(category_id), 'Zbeta Bubble Mailer', 99, 'Padded bubble mailer envelopes for fragile goods.' FROM categories WHERE org_id = $1`,
        [b.orgId],
      );
      await db.query("COMMIT");
      await embedProductDescriptions(db, b.orgId, testEmbedder());
    });
    return { a, b, empty };
  })());

// Three companies with data and vectors: set up once, before any test.
beforeAll(async () => {
  await loaded();
}, 600_000);

/** Every rule text of a company's policy folder. */
const rulesOf = (folder: string) => new Set(env.TEST_POLICIES[folder].flatMap((f) => splitRules(f.text).map((p) => p.content)));

const policy = async (user: TestUser, question: string) => (await callTool("search_sales_policy", { question }, user.token)).result;
const products = async (user: TestUser, args: object) => (await callTool("find_products", args, user.token)).result;

describe("search_sales_policy", () => {
  it("finds each company's OWN new-customer discount rule, with document, line and similarity", async () => {
    const { a, b } = await loaded();
    const question = "Can I give a new customer 15% off?";
    const ra = await policy(a, question);
    const rb = await policy(b, question);
    expect(ra.isError).toBeFalsy();
    expect(ra.structuredContent.abstained).toBe(false);
    expect(ra.structuredContent.model).toBe(TEST_EMBEDDING_MODEL);
    expect(ra.structuredContent.passages[0]).toMatchObject({
      document_id: "discounts",
      title: "Discounts",
      line: 6,
      citation: "Discounts, line 6",
      text: expect.stringMatching(/new customer may receive at most 5%/),
    });
    expect(rb.structuredContent.passages[0]).toMatchObject({ document_id: "discounts", line: 6, text: expect.stringMatching(/new customer gets no discount/) });
    expect(ra.content[0].text).toContain("(Discounts, line 6)");
    // At most three, closest first, all at or above the threshold.
    const sims = ra.structuredContent.passages.map((p: { similarity: number }) => p.similarity);
    expect(sims.length).toBeLessThanOrEqual(3);
    expect([...sims].sort((x, y) => y - x)).toEqual(sims);
    expect(Math.min(...sims)).toBeGreaterThanOrEqual(ra.structuredContent.threshold);
  });

  it("never returns another company's passage, even when asked with the other company's id", async () => {
    const { a, b } = await loaded();
    const mineA = rulesOf("company-a");
    const mineB = rulesOf("company-b");
    for (const question of ["new customer discount", "return opened goods refund", "credit limit and payment terms net 30", "discount above 10% approval"]) {
      for (const [me, mine, them] of [
        [a, mineA, b],
        [b, mineB, a],
      ] as const) {
        const res = await policy(me, question);
        expect(res.structuredContent.passages.length + Number(res.structuredContent.abstained), question).toBeGreaterThan(0);
        for (const p of res.structuredContent.passages as { text: string }[]) {
          expect(mine.has(p.text), `${question}: "${p.text}" is not one of the caller's own rules`).toBe(true);
        }
        expect(JSON.stringify(res)).not.toContain(them.orgId);
      }
    }
    // Asking for the other company by its id is refused: the schema knows no such argument (step 16).
    const named = (await callTool("search_sales_policy", { question: "new customer discount", org_id: b.orgId }, a.token)).result;
    expect(named.isError).toBe(true);
    expect(named.structuredContent).toBeUndefined();
  });

  it("abstains on a question the policies don't cover", async () => {
    const { a } = await loaded();
    const res = await policy(a, "What is the capital of France?");
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(res.content[0].text).toMatch(/don't cover this/);
    expect(res.content[0].text).toMatch(/Don't answer from general knowledge/);
  });

  it("says the policies aren't loaded (rather than 'not covered') for a company with none of this model", async () => {
    const { empty } = await loaded();
    const res = await policy(empty, "Can I give a new customer 15% off?");
    expect(res.structuredContent.abstained).toBe(true);
    expect(res.content[0].text).toMatch(/no policy documents loaded/);
    expect(res.content[0].text).toContain(TEST_EMBEDDING_MODEL);
    expect(res.content[0].text).toContain("npm run embed");
  });

  it("refuses a question that is too short or too long", async () => {
    const { a } = await loaded();
    expect((await policy(a, "hi")).isError).toBe(true);
    expect((await policy(a, "x".repeat(501))).isError).toBe(true);
  });
});

describe("find_products", () => {
  it("finds products by meaning in the caller's own catalog", async () => {
    const { a } = await loaded();
    const res = await products(a, { query: "bubble wrap for fragile goods", limit: 3 });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.abstained).toBe(false);
    expect(res.structuredContent.products[0]).toMatchObject({ name: "Bubble Wrap Roll 10m", category: "Packaging", list_price: 1100 });
    expect(res.structuredContent.products.length).toBeLessThanOrEqual(3);
  });

  it("never returns another company's product", async () => {
    const { a, b } = await loaded();
    const fromA = await products(a, { query: "padded bubble mailer envelopes for fragile goods", limit: 10 });
    expect(JSON.stringify(fromA)).not.toContain("Zbeta");
    const fromB = await products(b, { query: "padded bubble mailer envelopes for fragile goods", limit: 10 });
    expect(fromB.structuredContent.products[0].name).toBe("Zbeta Bubble Mailer");
  });

  it("finds a product by its code, where meaning alone isn't enough (hybrid)", async () => {
    const { a } = await loaded();
    const res = await products(a, { query: "price of the A5", limit: 3 });
    expect(res.structuredContent.products[0]).toMatchObject({ name: "Spiral Notebook A5", matched_by: expect.stringMatching(/words|both/) });
  });

  it("abstains when nothing matches, and says when descriptions aren't embedded yet", async () => {
    const { a, empty } = await loaded();
    const none = await products(a, { query: "a fishing boat" });
    expect(none.structuredContent).toMatchObject({ abstained: true, products: [] });
    expect(none.content[0].text).toMatch(/No product/);
    const notLoaded = await products(empty, { query: "a fishing boat" });
    expect(notLoaded.content[0].text).toMatch(/aren't searchable by meaning yet/);
    // Without vectors, words still work.
    const byWords = await products(empty, { query: "bubble wrap" });
    expect(byWords.structuredContent.products[0]).toMatchObject({ name: "Bubble Wrap Roll 10m", matched_by: "words", similarity: null });
  });
});
