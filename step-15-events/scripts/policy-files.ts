/** Reads policies/<folder>/*.md, for npm run embed and npm run eval:retrieval. */
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PolicyFile } from "../db/load-policies.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function readPolicies(folder: string): Promise<PolicyFile[]> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(folder)) throw new Error(`--policies takes a folder name under policies/, e.g. company-a.`);
  const dir = join(root, "policies", folder);
  const names = (await readdir(dir)).filter((f) => f.endsWith(".md")).sort();
  if (names.length === 0) throw new Error(`policies/${folder} has no .md files.`);
  return Promise.all(names.map(async (f) => ({ documentId: f.slice(0, -3), text: await readFile(join(dir, f), "utf8") })));
}
