import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listNotes, type NoteScope } from "../notes-store";
import { guard } from "./errors";
import { NoteSummary } from "./schemas";

const ListNotesInput = z.object({
  order: z
    .enum(["newest", "oldest"], { error: 'must be "newest" or "oldest".' })
    .default("newest")
    .describe("Sort by creation time. Defaults to newest first."),
  limit: z
    .number({ error: "must be a whole number from 1 to 50." })
    .int({ error: "must be a whole number from 1 to 50." })
    .min(1, { error: "must be at least 1." })
    .max(50, { error: "can be at most 50. To see more, ask for 50 and narrow down from there." })
    .default(20)
    .describe("How many notes to return, 1 to 50. Defaults to 20."),
});

const ListNotesOutput = z.object({
  notes: z.array(NoteSummary).describe("The notes, without their bodies."),
  total: z.number().int().describe("How many notes exist in total."),
});

export function registerListNotes(server: McpServer, notes: NoteScope): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List saved notes with their ID, title and creation time, newest first by default. Use this when the user wants to see their notes, or to find a note's ID before calling get_note or delete_note. It does not return note bodies; use get_note to read one note in full.",
      inputSchema: ListNotesInput,
      outputSchema: ListNotesOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    guard("list_notes", async ({ order, limit }) => {
      const output = await listNotes(notes, order, limit);
      const text =
        output.total === 0
          ? "There are no notes yet."
          : `Showing ${output.notes.length} of ${output.total} notes:\n` +
            output.notes.map((n) => `- ${n.title} (id ${n.id}, ${n.createdAt})`).join("\n");
      return { content: [{ type: "text" as const, text }], structuredContent: output };
    }),
  );
}
