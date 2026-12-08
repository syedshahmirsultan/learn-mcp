import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { registerListNotes } from "./tools/list-notes";
import { registerGetNote } from "./tools/get-note";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerNoteResources } from "./resources/notes";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerWhoAmI } from "./tools/whoami";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { noteScope } from "./notes-store";
import type { Caller } from "./auth/caller";

/** What the server may tell the outside world, passed in by index.ts. */
export interface ServerHooks {
  /** Called after a note is created or deleted, so clients can re-list resources. */
  onNotesChanged: () => void;
}

/**
 * Builds a brand-new MCP server for ONE request, from ONE verified caller.
 *
 * `caller` (user, company and current role) is built in index.ts from the
 * verified access token and the membership table. Handlers read it from here,
 * never from tool arguments, so the model can't act as someone else.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools, resources and prompts. Nothing
 * here may be stored in module scope: anything that must outlive a request
 * belongs in a store (KV, D1, Neon or a Durable Object), never in a Worker's
 * memory. The notes live in the Workers KV namespace bound as NOTES, each
 * user's under their own key prefix; companies and roles live in D1 (AUTH_DB).
 */
export function createServer(caller: Caller, hooks: ServerHooks): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.4.0",
  });

  // This caller's own notes: KV keys under org:<orgId>:user:<userId>:note:.
  // Tools and resources get only this scope, never the whole namespace.
  const notes = noteScope(env.NOTES, caller);

  // Tools: the model decides when to call these.
  registerWhoAmI(server, caller);
  registerListNotes(server, notes);
  registerGetNote(server, notes);
  registerCreateNote(server, notes, hooks.onNotesChanged);
  registerDeleteNote(server, notes, hooks.onNotesChanged);
  registerListCompanyMembers(server, env.AUTH_DB, caller);

  // Resources: the host application (or the user) decides what to read.
  registerNoteResources(server, notes);

  // Prompts: the user picks these, for example as a slash command.
  registerSummarizeNotes(server);

  return server;
}
