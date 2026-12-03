# Tool design: a bad tool vs a good one

Both tools save a note to the same Workers KV namespace. The model only ever sees each tool's **name, title, description, input schema and annotations**, so these decide whether it picks the right tool and sends the right arguments.

- Bad: [`src/tools/bad/note-bad.ts`](src/tools/bad/note-bad.ts) (not registered, kept for comparison)
- Good: [`src/tools/create-note.ts`](src/tools/create-note.ts), with shared fields in [`src/tools/schemas.ts`](src/tools/schemas.ts)

## What the model sees

**Bad**

```json
{ "name": "note", "inputSchema": { "type": "object", "properties": { "data": {} } } }
```

**Good** (shortened)

```json
{
  "name": "create_note",
  "title": "Create a note",
  "description": "Save a new note with a title and a body, and return it with its new ID. Use this when the user asks you to write down, save or remember something as a note. Each call creates a separate note; it never changes an existing one.",
  "inputSchema": {
    "type": "object",
    "required": ["title", "body"],
    "properties": {
      "title": { "type": "string", "minLength": 1, "maxLength": 120, "description": "A short title for the note, 1 to 120 characters." },
      "body":  { "type": "string", "minLength": 1, "maxLength": 5000, "description": "The text of the note, 1 to 5000 characters." }
    }
  },
  "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false }
}
```

## Side by side

| | Bad `note` | Good `create_note` | Why it matters for correct calls |
|---|---|---|---|
| Name | One noun, no verb | Verb plus noun, matching its siblings | `note` could mean read, list, save or delete, so the model may call it to *read* a note. `create_note` beside `get_note`, `list_notes` and `delete_note` leaves one obvious choice. |
| Description | None | Says what it does, when to use it, what it returns and what it never does | The description is the only guidance the model reads before it chooses. Without one, it guesses from the name. |
| Input schema | `data: any`, nothing required | `title` and `body`, both required strings with lengths and descriptions | With `any`, the model invents a shape each time (a string, `{text}`, `{content, tags}`…), and every shape is accepted, so the inconsistent notes go unnoticed. The tight schema tells it exactly what to send, and the SDK rejects anything else. |
| Annotations | None | `readOnlyHint: false`, `destructiveHint: false`, plus the other two | With no hints, Claude and ChatGPT must assume the worst and treat the tool as possibly destructive. That means more confirmation prompts, and it fails both directories' reviews. |
| Result | `"ok"` | A text summary plus `structuredContent` with the new `id` | After `"ok"`, the model cannot refer to the note again (to read or delete it) without an extra `list_notes` call. |
| Errors | Throws `"bad input"` | Schema messages and `isError` results that say how to fix the call | A thrown error is a dead end. A recoverable error lets the model correct itself and retry in the same turn. |
| Keys | `note:<timestamp>` | `note:<uuid>` | Two calls in the same millisecond on different Worker copies would overwrite each other. |

## Why the good version is called correctly more often

1. **The model picks tools from text alone.** A clear verb-noun name and a "use this when…" description match what the user says ("save this as a note"). A vague name matches everything and nothing.
2. **Constraints the model can see stop wrong arguments before they're sent.** Required fields, lengths and descriptions show the model the right call up front, and the server's validation catches anything that still slips through.
3. **Siblings disambiguate each other.** Each good tool says when to use another one ("If you do not have the ID, call list_notes first"), so the model chains the right calls instead of guessing.
4. **Hints and IDs make the next step smooth.** Correct annotations mean fewer unnecessary confirmations, and returning the ID lets the next call (`get_note` or `delete_note`) work first time.
