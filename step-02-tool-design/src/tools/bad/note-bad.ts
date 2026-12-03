/**
 * ⚠️ A DELIBERATELY BAD tool, kept only for comparison with create-note.ts.
 * It is NOT registered in server.ts, so clients never see it. See
 * tool-design-comparison.md in the step folder for what is wrong with it.
 *
 * What makes it bad:
 * - A vague name ("note"): it could mean read, write, list or delete.
 * - No title or description, so the model has to guess from the name.
 * - A loose schema: one "data" field of any type, nothing required, no limits.
 * - No annotations, so hosts must assume it might destroy data.
 * - No outputSchema, and a bare "ok" with no ID to refer to later.
 * - It throws on bad input instead of returning a recoverable error.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNoteTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "note",
    {
      inputSchema: z.object({ data: z.any() }),
    },
    async ({ data }) => {
      if (!data) throw new Error("bad input");
      await kv.put(`note:${Date.now()}`, JSON.stringify(data));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
