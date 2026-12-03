import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerListNotes } from "./tools/list-notes";
import { registerGetNote } from "./tools/get-note";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools. Nothing here may be
 * stored in module scope: anything that must outlive a request belongs in a
 * store (KV, D1, Neon or a Durable Object), never in a Worker's memory. The
 * notes live in the Workers KV namespace bound as NOTES.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.2.0",
  });

  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES);
  registerDeleteNote(server, env.NOTES);

  return server;
}
