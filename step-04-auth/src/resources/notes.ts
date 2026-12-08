import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import { getNote, listNotes, type NoteScope } from "../notes-store";
import { NoteId } from "../tools/schemas";

/**
 * Publishes every note as a resource at note://{id}.
 *
 * A resource is data the host application (or the user) chooses to put into
 * the conversation, for example by attaching a note to a chat. The model
 * does not call it like a tool, and reading it never changes anything.
 *
 * One resource template serves every note: resources/list asks the template's
 * list callback for the current notes, and resources/read fills {id} from the
 * URI and loads that one note from KV.
 */

// KV can hold up to 1,000 keys per page; listNotes reads every page, so this
// limit only caps how many notes one resources/list answer carries.
const LIST_LIMIT = 200;

export const noteUri = (id: string) => `note://${id}`;

export function registerNoteResources(server: McpServer, scope: NoteScope): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(scope, "newest", LIST_LIMIT);
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            // Without its own title each entry would inherit the template's
            // title ("Note"), and clients show the title first.
            title: n.title,
            description: `Note created ${n.createdAt}`,
            mimeType: "text/markdown",
          })),
        };
      },
    }),
    {
      title: "Note",
      description: "One saved note, as markdown: the title as a heading, then the body.",
      mimeType: "text/markdown",
    },
    async (uri, { id }) => {
      // The template matches any text after note://, so check it is a real
      // note ID before going to KV. A bad or unknown ID is "not found", the
      // standard resources error, rather than a crash.
      const parsed = NoteId.safeParse(id);
      const note = parsed.success ? await getNote(scope, parsed.data) : null;
      if (!note) throw new ResourceNotFoundError(uri.href, `No note has the URI ${uri.href}.`);

      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: `# ${note.title}\n\n${note.body}`,
          },
        ],
      };
    },
  );
}
