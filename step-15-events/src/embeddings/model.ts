/** The embedding constants and the Embedder shape, shared by ./embed.ts and ./test-embedder.ts. */

export const EMBEDDING_DIMENSIONS = 1024;
export const BGE_M3 = "@cf/baai/bge-m3";
/** Texts per call. bge-m3 takes a list; smaller batches keep each request quick. */
export const MAX_BATCH = 50;

export interface Embedder {
  /** Stored in embedding_model next to every vector this embedder makes. */
  readonly model: string;
  /** The raw answer for one batch, not yet checked. Use embed() (./embed.ts), which checks it. */
  embedBatch(texts: string[]): Promise<unknown>;
}
