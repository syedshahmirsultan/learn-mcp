import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { bgeM3Embedder, checkVectors, embed, embedderFromEnv, EmbeddingShapeError, EMBEDDING_DIMENSIONS, MAX_BATCH } from "../src/embeddings/embed";
import { parsePolicy, splitRules } from "../src/embeddings/rules";
import { lexiconTokens, lexiconVector, TEST_EMBEDDING_MODEL, testEmbedder } from "../src/embeddings/test-embedder";

const ones = (n: number) => Array<number>(n).fill(0.01);
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

describe("embed() checks every vector", () => {
  /** A stand-in for env.AI.run that answers like bge-m3 ({ shape, data }), with vectors of `dims` numbers. */
  const fakeAi = (dims: number, calls: string[][] = []) =>
    bgeM3Embedder(async (text) => {
      calls.push(text);
      return { shape: [text.length, dims], data: text.map(() => ones(dims)) };
    });

  it("accepts one vector of 1,024 numbers per text", async () => {
    const vectors = await embed(fakeAi(1024), ["a", "b", "c"]);
    expect(vectors).toHaveLength(3);
    expect(vectors.every((v) => v.length === EMBEDDING_DIMENSIONS)).toBe(true);
  });

  it("fails loudly on 1,023 or 1,025 numbers", async () => {
    await expect(embed(fakeAi(1023), ["a"])).rejects.toThrow(/vector 0 has 1023 numbers, expected exactly 1024/);
    await expect(embed(fakeAi(1025), ["a"])).rejects.toThrow(EmbeddingShapeError);
  });

  it("fails on a missing vector, a missing data field or a number that isn't finite", async () => {
    expect(() => checkVectors(2, [ones(1024)])).toThrow(/1 vectors for 2 texts/);
    await expect(embed(bgeM3Embedder(async () => ({ shape: [1, 1024] })), ["a"])).rejects.toThrow(/no list of vectors/);
    expect(() => checkVectors(1, [[...ones(1023), Number.NaN]])).toThrow(/not a finite number/);
  });

  it("sends at most MAX_BATCH texts per call and keeps the order", async () => {
    const calls: string[][] = [];
    const texts = Array.from({ length: MAX_BATCH * 2 + 1 }, (_, i) => `t${i}`);
    expect(await embed(fakeAi(1024, calls), texts)).toHaveLength(texts.length);
    expect(calls.map((c) => c.length)).toEqual([MAX_BATCH, MAX_BATCH, 1]);
    expect(calls.flat()).toEqual(texts);
  });

  it("uses the test embedder in tests (EMBEDDINGS=test), so no test calls Workers AI", () => {
    expect(env.EMBEDDINGS).toBe("test");
    expect(embedderFromEnv(env).model).toBe(TEST_EMBEDDING_MODEL);
  });
});

describe("the test embedder (test-lexicon-v1)", () => {
  it("is deterministic, 1,024 numbers long and of length 1", async () => {
    const [a, b] = await embed(testEmbedder(), ["Returns within 30 days", "Returns within 30 days"]);
    expect(a).toEqual(b);
    expect(a).toHaveLength(1024);
    expect(Math.hypot(...a)).toBeCloseTo(1, 10);
  });

  it("maps synonyms to one word", () => {
    expect(lexiconTokens("Can I get a refund?")).toEqual(["get", "return"]);
    expect(lexiconTokens("a markdown or price cut")).toEqual(["discount", "discount"]);
    expect(lexiconTokens("15% off")).toEqual(["15", "percent", "discount"]);
    expect(lexiconTokens("buy on credit, net 30")).toEqual(["buy", "terms", "terms", "30"]);
  });

  it("puts a question closer to the rule it is about than to an unrelated rule", () => {
    const q = lexiconVector("Can a customer get a refund on opened goods?");
    const returnsRule = lexiconVector("Opened goods may be returned within 14 days only if they are faulty.");
    const creditRule = lexiconVector("The credit limit for a customer is 500,000 rupees of unpaid invoices.");
    expect(cosine(q, returnsRule)).toBeGreaterThan(cosine(q, creditRule));
  });

  it("still gives a valid vector for text with no words", () => {
    expect(checkVectors(1, [lexiconVector("?!")])).toHaveLength(1);
  });
});

describe("splitRules: one passage per numbered rule", () => {
  it("keeps each rule with its line number in the file, and the title", () => {
    const text = "# Returns\n\n1. Unopened goods within 30 days.\r\n2. Opened goods only if faulty.\n";
    expect(parsePolicy(text)).toEqual({
      title: "Returns",
      passages: [
        { line: 3, content: "1. Unopened goods within 30 days." },
        { line: 4, content: "2. Opened goods only if faulty." },
      ],
    });
  });

  it("refuses text that isn't a rule, a rule over 1,000 characters, and a document with no title or rules", () => {
    expect(() => splitRules("# T\n1. ok\nloose text")).toThrow(/Line 3 is not a numbered rule/);
    expect(() => splitRules(`# T\n1. ${"x".repeat(1000)}`)).toThrow(/Line 2 is 1003 characters/);
    expect(() => splitRules("1. no title")).toThrow(/no title/);
    expect(() => splitRules("# Only a title")).toThrow(/no numbered rules/);
  });

  it("splits every sample policy, and the two companies' discount limits differ", () => {
    for (const [company, files] of Object.entries(env.TEST_POLICIES)) {
      expect(files.map((f) => f.documentId), company).toEqual(["credit-terms", "discounts", "returns"]);
      for (const f of files) expect(splitRules(f.text).length, `${company}/${f.documentId}`).toBeGreaterThanOrEqual(4);
    }
    const max = (company: string) =>
      env.TEST_POLICIES[company].find((f) => f.documentId === "discounts")!.text.match(/more than (\d+)%/)![1];
    expect([max("company-a"), max("company-b")]).toEqual(["15", "10"]);
  });
});
