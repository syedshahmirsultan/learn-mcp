import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { deleteNote, type NoteScope } from "../notes-store";
import { guard, notFound } from "./errors";
import { NoteId } from "./schemas";

const DeleteNoteOutput = z.object({
  id: z.string().describe("The ID of the deleted note."),
  deleted: z.literal(true).describe("Always true when the call succeeds."),
});

export function registerDeleteNote(server: McpServer, notes: NoteScope, onNotesChanged: () => void): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one note by its ID. Use this only when the user asks to delete or remove a specific note. A deleted note cannot be recovered. If you do not have the ID, call list_notes first.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: DeleteNoteOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    guard("delete_note", async ({ id }) => {
      if (!(await deleteNote(notes, id))) return notFound(id, ", so nothing was deleted");
      onNotesChanged(); // the resource list now has one note fewer
      return {
        content: [{ type: "text" as const, text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    }),
  );
}
