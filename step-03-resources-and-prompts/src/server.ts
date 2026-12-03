import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerListNotes } from "./tools/list-notes";
import { registerGetNote } from "./tools/get-note";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerNoteResources } from "./resources/notes";
import { registerSummarizeNotes } from "./prompts/summarize-notes";

/** What the server may tell the outside world, passed in by index.ts. */
export interface ServerHooks {
  /** Called after a note is created or deleted, so clients can re-list resources. */
  onNotesChanged: () => void;
}

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools, resources and prompts. Nothing
 * here may be stored in module scope: anything that must outlive a request
 * belongs in a store (KV, D1, Neon or a Durable Object), never in a Worker's
 * memory. The notes live in the Workers KV namespace bound as NOTES.
 */
export function createServer(hooks: ServerHooks): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-03",
    version: "0.3.0",
  });

  // Tools: the model decides when to call these.
  registerListNotes(server, env.NOTES);
  registerGetNote(server, env.NOTES);
  registerCreateNote(server, env.NOTES, hooks.onNotesChanged);
  registerDeleteNote(server, env.NOTES, hooks.onNotesChanged);

  // Resources: the host application (or the user) decides what to read.
  registerNoteResources(server, env.NOTES);

  // Prompts: the user picks these, for example as a slash command.
  registerSummarizeNotes(server);

  return server;
}
