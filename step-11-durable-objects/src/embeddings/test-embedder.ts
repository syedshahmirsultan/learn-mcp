/**
 * test-lexicon-v1: a stand-in for bge-m3 in tests (EMBEDDINGS=test).
 *
 * Offline and deterministic: the same text always gives the same 1,024
 * numbers, with no network and no Cloudflare login, so `npm test` and CI can
 * run search end to end. It is NOT a real model. It only knows words, not
 * meaning: it maps a few synonyms to one word (refund -> return, credit ->
 * terms, markdown -> discount), then marks which words appear, each in one
 * of 1,024 buckets. Texts sharing words point the same way, which is enough
 * to test that a search finds the right company's rule.
 *
 * Its vectors carry the model name test-lexicon-v1, so they are never
 * compared with bge-m3 vectors (see ./embed.ts).
 */
import { EMBEDDING_DIMENSIONS, type Embedder } from "./model.ts";

export const TEST_EMBEDDING_MODEL = "test-lexicon-v1";

/** Phrases first (they are two words), then single words, each to one canonical word. */
const PHRASES: [RegExp, string][] = [
  [/\bprice cuts?\b/g, "discount"],
  [/\bpurchase orders?\b/g, "po"],
  [/\bpayment terms?\b/g, "terms"],
  [/\bnet (\d+)\b/g, "terms $1"],
  [/(\d+)\s*%/g, "$1 percent"],
];

const SYNONYMS: Record<string, string> = {
  discounts: "discount",
  markdown: "discount",
  markdowns: "discount",
  off: "discount",
  refund: "return",
  refunds: "return",
  returns: "return",
  returned: "return",
  exchange: "return",
  exchanges: "return",
  credit: "terms",
  invoice: "terms",
  invoices: "terms",
  pay: "terms",
  payment: "terms",
  customers: "customer",
  buyer: "customer",
  buyers: "customer",
  days: "day",
  orders: "order",
};

/** Words too common to say anything about a rule. */
const STOP = new Set(
  "a an and are as at be by can do for from give i if in is it may me must my no not of on or our the their they this to up we what when who will with within you your".split(
    " ",
  ),
);

/** The canonical words of a text, in order. Exported for the tests. */
export function lexiconTokens(text: string): string[] {
  let t = text.toLowerCase();
  for (const [pattern, word] of PHRASES) t = t.replace(pattern, ` ${word} `);
  return t
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => SYNONYMS[w] ?? w);
}

/** FNV-1a, a tiny well-known string hash: picks each word's bucket. */
function fnv1a(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * One text's vector: a 1 in the bucket of each word that appears, scaled to
 * length 1 (as bge-m3's are). Presence, not counts: a rule that says
 * "discount" three times shouldn't outrank one that answers the question.
 */
export function lexiconVector(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of new Set(lexiconTokens(text))) v[fnv1a(word) % EMBEDDING_DIMENSIONS] += 1;
  const norm = Math.hypot(...v);
  // A text with no words left (only stopwords) still gets a valid vector.
  if (norm === 0) {
    v[0] = 1;
    return v;
  }
  return v.map((x) => x / norm);
}

export function testEmbedder(): Embedder {
  return {
    model: TEST_EMBEDDING_MODEL,
    embedBatch: async (texts) => texts.map(lexiconVector),
  };
}
