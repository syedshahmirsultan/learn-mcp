import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
// The skill files, bundled into the Worker as text: a Worker has no file
// system to read them from at run time. Vite's ?raw turns each file into a
// string at build time, so what clients receive is exactly what is in git.
import weeklyReorderReview from "./weekly-reorder-review/SKILL.md?raw";

/**
 * Skills over MCP (io.modelcontextprotocol/skills): packaged know-how the
 * model loads on demand, served next to the tools it describes.
 *
 * Each skill is a folder here, with a SKILL.md. It is versioned in git with the
 * tools it names, and test/skills.test.ts fails if it names a tool, or a part
 * of one, that the server doesn't have. The extension has no version field:
 * clients notice a change because the file digests change, and ask the user to
 * approve the skill again. metadata.version is for people.
 *
 * The SDK's SkillsExtension declares the capability, answers skills/list and
 * skills/get, serves the files through resources/read, and computes the digests.
 * We decide WHICH skills there are and how long a result may be kept.
 *
 * EVERY COMPANY GETS THE SAME SKILL, and it holds no company's data: its tools
 * are what is scoped to the caller's company. That is why no tenant context
 * comes in here. A skill built from a company's own text would need it.
 */
export const SKILLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "weekly-reorder-review": { "SKILL.md": weeklyReorderReview },
};

/** Every skill file is skill://stockroom/<skill-name>/<file>. */
const PREFIX = "stockroom";

/** One minute, so an edited skill arrives quickly. Private, like every other answer of this server (SECURITY.md, R11). */
const CACHE = { ttlMs: 60_000, cacheScope: "private" } as const;

const served = (): Promise<{ entry: Skill; files: Map<string, string> }[]> =>
  Promise.all(
    Object.entries(SKILLS).map(async ([name, files]) => ({
      // Computes the digests and sizes, and checks that the name matches the folder.
      entry: await skillEntry(`${PREFIX}/${name}`, { ...files }),
      files: new Map(Object.entries(files).map(([path, text]) => [`skill://${PREFIX}/${name}/${path}`, text])),
    })),
  );

const source: SkillSource = {
  async list() {
    return { skills: (await served()).map((s) => s.entry) };
  },
  async get(uri) {
    return (await served()).find((s) => s.entry.uri === uri)?.entry;
  },
  // Only the files listed above exist.
  async read(uri) {
    for (const { files } of await served()) {
      const text = files.get(uri);
      if (text !== undefined) return { text, mimeType: "text/markdown" };
    }
    return undefined;
  },
  // Each SKILL.md is in resources/list too, for an app that has no skills.
  async listResources() {
    return (await served()).map(({ entry }) => ({ uri: entry.uri, name: entry.frontmatter.name, description: entry.frontmatter.description, mimeType: "text/markdown" }));
  },
};

/** The skills for one request's server: call .attach(server) before it connects. */
export const createSkills = (): SkillsExtension => new SkillsExtension({ source, cacheHint: CACHE });
