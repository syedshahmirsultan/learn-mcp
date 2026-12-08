import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getNote, type NoteScope } from "../notes-store";
import { guard, notFound } from "./errors";
import { Note, NoteId } from "./schemas";

export function registerGetNote(server: McpServer, notes: NoteScope): void {
  server.registerTool(
    "get_note",
    {
      title: "Get a note",
      description:
        "Read one note in full (title, body and creation time) by its ID. Use this when the user wants to read or quote a specific note. If you do not have the ID, call list_notes first.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: Note,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("get_note", async ({ id }) => {
      const note = await getNote(notes, id);
      if (!note) return notFound(id);
      return {
        content: [{ type: "text" as const, text: `${note.title}\n\n${note.body}` }],
        structuredContent: note,
      };
    }),
  );
}
