import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote, type NoteScope } from "../notes-store";
import { guard } from "./errors";
import { Body, Note, Title } from "./schemas";

export function registerCreateNote(server: McpServer, notes: NoteScope, onNotesChanged: () => void): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new note with a title and a body, and return it with its new ID. Use this when the user asks you to write down, save or remember something as a note. Each call creates a separate note; it never changes an existing one.",
      inputSchema: z.object({ title: Title, body: Body }),
      outputSchema: Note,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    guard("create_note", async ({ title, body }) => {
      const note = await createNote(notes, title, body);
      onNotesChanged(); // the resource list now has one more note
      return {
        content: [{ type: "text" as const, text: `Saved note "${note.title}" with ID ${note.id}.` }],
        structuredContent: note,
      };
    }),
  );
}
