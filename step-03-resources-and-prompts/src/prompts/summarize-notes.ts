import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * summarize_notes: a prompt the USER picks (for example as a slash command),
 * not something the model calls.
 *
 * A prompt only builds messages; it reads and changes nothing. The messages
 * tell the model which tools and resources to use, so the work itself happens
 * through list_notes, the note://{id} resources and get_note, exactly as if
 * the user had typed the request.
 *
 * Notes have no tag field, so a tag is a hashtag written in the note text,
 * such as #pricing.
 */

// Prompt arguments arrive as strings only. A tag is one word: letters,
// digits, "-" or "_", with or without the leading "#".
const Tag = z
  .string()
  .trim()
  .regex(/^#?[\p{L}\p{N}_-]{1,40}$/u, {
    error: "must be one word of up to 40 letters, digits, - or _, such as pricing or #pricing.",
  })
  .transform((t) => (t.startsWith("#") ? t : `#${t}`))
  .optional()
  .describe("Optional. Only summarize notes containing this hashtag, such as pricing or #pricing.");

export function buildSummarizeNotesText(tag?: string): string {
  const scope = tag
    ? `Only use notes whose title or body contains the hashtag ${tag} (case does not matter). Ignore every other note.`
    : "Use every note.";

  return [
    "Summarize my saved notes from the notes server.",
    "",
    "1. Call the list_notes tool to get every note's ID and title. Ask for up to 100 notes, newest first.",
    "2. Read each note's text. Prefer the note://{id} resource for that note; if you cannot read resources here, call the get_note tool with the note's ID instead.",
    `3. ${scope}`,
    "4. Write a short summary: group related notes, lead with decisions and open actions, and name the note title behind each point so I can find it.",
    "",
    tag
      ? `If no note contains ${tag}, say so plainly and list the titles you checked. Do not invent notes or content.`
      : "If there are no notes, say so plainly. Do not invent notes or content.",
    "Only read notes. Do not create or delete any note while doing this.",
  ].join("\n");
}

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Summarize your saved notes, optionally only the ones tagged with a hashtag such as #pricing.",
      argsSchema: z.object({ tag: Tag }),
    },
    ({ tag }) => ({
      description: tag ? `Summarize the notes tagged ${tag}` : "Summarize all notes",
      messages: [{ role: "user", content: { type: "text", text: buildSummarizeNotesText(tag) } }],
    }),
  );
}
