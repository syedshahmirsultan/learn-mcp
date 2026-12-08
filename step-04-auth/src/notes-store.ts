/**
 * Every read and write of a note goes through here, to the Workers KV
 * namespace bound as NOTES. Nothing is kept in the Worker's memory: Cloudflare
 * runs many copies (isolates) of this Worker in many places and can throw any
 * of them away between two requests, so only a shared store survives.
 *
 * Layout: one KV key per note, "org:<orgId>:user:<userId>:note:<id>". The
 * value is the whole note as JSON. The key's metadata holds { title, createdAt },
 * so list_notes can show titles from one KV list() call without fetching every note.
 *
 * Every function takes a NoteScope, never a bare KV namespace, and builds its
 * keys from the scope's prefix. The scope comes from the verified caller
 * (company from the token, user from the token), so a note ID alone can never
 * reach another user's or another company's note: the same ID under someone
 * else's prefix is simply a different key, and lists only see one prefix.
 */
import type { Caller } from "./auth/caller";

export const TITLE_MAX = 120;
export const BODY_MAX = 5000;

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string; // ISO 8601 UTC
}

export interface NoteSummary {
  id: string;
  title: string;
  createdAt: string;
}

type NoteMetadata = Omit<NoteSummary, "id">;

/** Where one caller's notes live: their own KV key prefix. */
export interface NoteScope {
  kv: KVNamespace;
  /** "org:<orgId>:user:<userId>:note:" */
  prefix: string;
}

export function noteScope(kv: KVNamespace, caller: Pick<Caller, "orgId" | "userId">): NoteScope {
  return { kv, prefix: `org:${caller.orgId}:user:${caller.userId}:note:` };
}

const key = (scope: NoteScope, id: string) => `${scope.prefix}${id}`;

export async function createNote(scope: NoteScope, title: string, body: string): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    title,
    body,
    createdAt: new Date().toISOString(),
  };
  const metadata: NoteMetadata = { title: note.title, createdAt: note.createdAt };
  await scope.kv.put(key(scope, note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(scope: NoteScope, id: string): Promise<Note | null> {
  return scope.kv.get<Note>(key(scope, id), "json");
}

/** Returns true if the note existed and was deleted, false if it was not there. */
export async function deleteNote(scope: NoteScope, id: string): Promise<boolean> {
  if ((await scope.kv.get(key(scope, id))) === null) return false;
  await scope.kv.delete(key(scope, id));
  return true;
}

/**
 * KV lists keys in key order, not by date, so we read every key (one page
 * holds up to 1,000) and sort by createdAt here. That is fine for a notes
 * demo; business data moves to Postgres in step 5.
 */
export async function listNotes(
  scope: NoteScope,
  order: "newest" | "oldest",
  limit: number,
): Promise<{ notes: NoteSummary[]; total: number }> {
  const all: NoteSummary[] = [];
  let cursor: string | undefined;
  do {
    // Only this caller's prefix: other users' keys are never even listed.
    const page = await scope.kv.list<NoteMetadata>({ prefix: scope.prefix, cursor });
    for (const k of page.keys) {
      if (!k.metadata) continue;
      all.push({ id: k.name.slice(scope.prefix.length), ...k.metadata });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  all.sort((a, b) =>
    order === "newest" ? b.createdAt.localeCompare(a.createdAt) : a.createdAt.localeCompare(b.createdAt),
  );
  return { notes: all.slice(0, limit), total: all.length };
}
