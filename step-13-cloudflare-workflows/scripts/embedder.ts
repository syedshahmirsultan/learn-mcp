/**
 * The embedder for scripts on your machine (npm run embed, npm run
 * eval:retrieval): the offline test embedder with EMBEDDINGS=test, otherwise
 * bge-m3 through the Workers AI REST API, with the token from the
 * git-ignored .env.workers-ai (see .env.example and scripts/embed.ts for why
 * it isn't called CLOUDFLARE_API_TOKEN). The Worker uses the AI binding instead.
 */
import { BGE_M3, bgeM3Embedder, type Embedder } from "../src/embeddings/embed.ts";
import { testEmbedder } from "../src/embeddings/test-embedder.ts";

export function chooseEmbedder(): Embedder {
  if (process.env.EMBEDDINGS === "test") return testEmbedder();
  const token = process.env.WORKERS_AI_API_TOKEN;
  const account = process.env.WORKERS_AI_ACCOUNT_ID;
  if (!token || !account) {
    console.error("WORKERS_AI_API_TOKEN and WORKERS_AI_ACCOUNT_ID must be in .env.workers-ai (see .env.example),");
    console.error("or run with EMBEDDINGS=test for the offline test embedder.");
    process.exit(1);
  }
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${BGE_M3}`;
  return bgeM3Embedder(async (text) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; result?: unknown; errors?: { message?: string }[] };
    if (!res.ok || !body.success) {
      // Cloudflare's own error messages, never the token.
      const why = body.errors?.map((e) => e.message).join("; ") || res.statusText;
      throw new Error(`Workers AI refused the request (HTTP ${res.status}): ${why}`);
    }
    return body.result;
  });
}
