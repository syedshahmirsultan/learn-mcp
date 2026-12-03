import { z } from "zod";
import { BODY_MAX, TITLE_MAX } from "../notes-store";

// Each schema carries its own error text. The SDK sends these messages back
// to the model when a call breaks the schema, so they say how to fix the call.

// Note IDs are UUIDs made by create_note, so the schema rejects anything else
// before the handler runs.
export const NoteId = z
  .uuid({
    error: "must be a note ID (a UUID such as 3f2b8c1e-...). Call list_notes to find the ID; do not use the note's title.",
  })
  .describe("The note's ID, a UUID returned by create_note or list_notes.");

export const NoteSummary = z.object({
  id: z.string().describe("The note's ID."),
  title: z.string().describe("The note's title."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 UTC."),
});

export const Note = NoteSummary.extend({
  body: z.string().describe("The full text of the note."),
});

export const Title = z
  .string({ error: "is required: give the note a short title." })
  .trim()
  .min(1, { error: "cannot be empty: give the note a short title." })
  .max(TITLE_MAX, { error: `is too long: keep it to ${TITLE_MAX} characters and put the rest in the body.` })
  .describe(`A short title for the note, 1 to ${TITLE_MAX} characters.`);

export const Body = z
  .string({ error: "is required: give the text of the note." })
  .trim()
  .min(1, { error: "cannot be empty: give the text of the note." })
  .max(BODY_MAX, { error: `is too long: keep it to ${BODY_MAX} characters, or split it into several notes.` })
  .describe(`The text of the note, 1 to ${BODY_MAX} characters.`);
