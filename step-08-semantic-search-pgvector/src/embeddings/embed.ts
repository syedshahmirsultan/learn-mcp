/**
 * EMBEDDINGS: text in, 1,024 numbers out, one list per text.
 *
 * Used by the Worker (search tools, through the AI binding) and by
 * scripts/embed.ts on your machine (through the Workers AI REST API), so this
 * file is plain TypeScript with no Worker or Node imports. Its imports end in
 * .ts because Node runs the scripts without a bundler.
 *
 * Two embedders, one check:
 * - bge-m3 on Workers AI (@cf/baai/bge-m3), the real model.
 * - test-lexicon-v1 (./test-embedder.ts), offline and deterministic, chosen
 *   with EMBEDDINGS=test, so tests and CI need no network or Cloudflare login.
 *
 * THE SAME MODEL ON BOTH SIDES: a stored passage's vector and a question's
 * vector can only be compared if one model made both. Each model has its own
 * "map" of meaning, so a bge-m3 vector next to a test-lexicon-v1 vector (or a
 * future model's) is noise. That's why every stored row records
 * embedding_model and a search only compares rows of the model it embedded
 * the question with.
 */
import { BGE_M3, EMBEDDING_DIMENSIONS, MAX_BATCH, type Embedder } from "./model.ts";
import { testEmbedder } from "./test-embedder.ts";

export { BGE_M3, EMBEDDING_DIMENSIONS, MAX_BATCH, type Embedder };

/** Thrown when a model's answer isn't one vector of exactly 1,024 finite numbers per text. */
export class EmbeddingShapeError extends Error {
  override name = "EmbeddingShapeError";
}

/**
 * Embeds texts in batches and FAILS LOUDLY unless every text got exactly one
 * vector of exactly 1,024 finite numbers. A wrong-sized vector would be
 * refused by the vector(1024) column anyway, but a question's vector is never
 * stored, so the check must happen here, before any search uses it.
 */
export async function embed(embedder: Embedder, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) {
    const batch = texts.slice(i, i + MAX_BATCH);
    out.push(...checkVectors(batch.length, await embedder.embedBatch(batch), embedder.model));
  }
  return out;
}

/** Checks one batch's answer: `expected` vectors, each of EMBEDDING_DIMENSIONS finite numbers. */
export function checkVectors(expected: number, vectors: unknown, model = "the model"): number[][] {
  if (!Array.isArray(vectors)) {
    throw new EmbeddingShapeError(`${model} returned no list of vectors.`);
  }
  if (vectors.length !== expected) {
    throw new EmbeddingShapeError(`${model} returned ${vectors.length} vectors for ${expected} texts.`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
      const got = Array.isArray(v) ? `${v.length} numbers` : typeof v;
      throw new EmbeddingShapeError(`${model}: vector ${i} has ${got}, expected exactly ${EMBEDDING_DIMENSIONS}.`);
    }
    if (!v.every((x) => typeof x === "number" && Number.isFinite(x))) {
      throw new EmbeddingShapeError(`${model}: vector ${i} contains something that is not a finite number.`);
    }
  });
  return vectors as number[][];
}

/**
 * bge-m3 on Workers AI. `run` sends one batch and returns the model's result
 * object, { shape, data }: env.AI.run in the Worker, a fetch to the REST API
 * in scripts/embed.ts. The vectors are in `data`.
 */
export function bgeM3Embedder(run: (texts: string[]) => Promise<unknown>): Embedder {
  return {
    model: BGE_M3,
    async embedBatch(texts) {
      const result = await run(texts);
      return typeof result === "object" && result !== null && "data" in result ? result.data : undefined;
    },
  };
}

/** The Worker's embedder: the test embedder when EMBEDDINGS is "test", otherwise bge-m3 through the AI binding. */
export function embedderFromEnv(env: { AI: Ai; EMBEDDINGS?: string }): Embedder {
  if (env.EMBEDDINGS === "test") return testEmbedder();
  return bgeM3Embedder((text) => env.AI.run(BGE_M3, { text }));
}

/** A vector as pgvector's text form, '[0.1,0.2,...]', to send as a query parameter cast with ::vector. */
export function toSqlVector(v: number[]): string {
  return `[${v.join(",")}]`;
}
