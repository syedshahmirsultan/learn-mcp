import { SkillsExtension, skillEntry, type Skill, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../tenant";
import { getPlaybook } from "../company/playbook";
import { PLAYBOOK_SKILL_NAME, renderPlaybookSkill } from "./company-playbook";
// The skill files, bundled into the Worker as text: a Worker has no file
// system to read them from at run time. Vite's ?raw turns each file into a
// string at build time, so what clients receive is exactly what is in git.
import monthlySalesReviewSkill from "./monthly-sales-review/SKILL.md?raw";
import monthlySalesReviewTemplate from "./monthly-sales-review/references/review-template.md?raw";
import salesEventFollowUpSkill from "./sales-event-follow-up/SKILL.md?raw";

/**
 * Skills over MCP (io.modelcontextprotocol/skills): packaged know-how the
 * model loads on demand, served next to the tools it describes.
 *
 * Each skill is a folder here, beside src/tools: a SKILL.md (frontmatter
 * name and description, then the procedure) and any files it links to. The
 * folder is versioned in git with the tools it names, so a change to a tool
 * and to its skill ship together (test/skills.test.ts fails if a skill names
 * a tool the server no longer has). The extension has no version field:
 * clients notice a change because the file digests change, and ask the user
 * to approve the skill again. frontmatter metadata.version is for people.
 *
 * What the SDK's SkillsExtension does for us: declares the capability in
 * server/discover, answers skills/list and skills/get, serves every skill
 * file through resources/read (a skill:// resource template), computes each
 * file's sha256 digest and size (skillEntry), checks the frontmatter and
 * paths, and adds ttlMs and cacheScope to every result.
 *
 * What we still decide, here: WHICH skills a caller may see (the source
 * below is built per request from the verified tenant context, never from
 * input: the shared skills plus the caller's own company playbook) and HOW LONG and WITH WHOM a result may be cached (SKILLS_CACHE).
 */

/** Every skill URI is skill://stockroom/<skill-name>/<file>. */
export const SKILL_PREFIX = "stockroom";

/** Skills served to every company: they hold no company's data, and their tools are company-scoped. */
export const SHARED_SKILLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "monthly-sales-review": {
    "SKILL.md": monthlySalesReviewSkill,
    "references/review-template.md": monthlySalesReviewTemplate,
  },
  // What to do when an event (src/events) arrives. The event itself never says:
  // it holds facts, and this and the user's own words hold the instructions.
  "sales-event-follow-up": { "SKILL.md": salesEventFollowUpSkill },
};

/**
 * One cache hint covers every skills result (the SDK allows one per
 * extension). PRIVATE, because the list and the company-playbook skill depend on
 * the caller's company: a shared cache must never
 * hand one company's list or playbook to another. ttlMs is how long a client
 * may reuse a result before asking again: one minute, so an edited skill
 * reaches clients quickly.
 */
export const SKILLS_CACHE = { ttlMs: 60_000, cacheScope: "private" } as const;

interface ServedSkill {
  readonly entry: Skill;
  /** File content by its skill:// URI. Only these URIs are served. */
  readonly files: ReadonlyMap<string, string>;
}

async function serve(name: string, files: Readonly<Record<string, string>>): Promise<ServedSkill> {
  // skillEntry computes the digests and sizes from these exact strings, and
  // checks that the frontmatter name matches the folder.
  const entry = await skillEntry(`${SKILL_PREFIX}/${name}`, { ...files });
  const byUri = new Map(Object.entries(files).map(([path, text]) => [`skill://${SKILL_PREFIX}/${name}/${path}`, text]));
  return { entry, files: byUri };
}

/**
 * The skills THIS caller may see: the shared skills, plus the
 * company-playbook skill built from the caller's own company playbook (when
 * its admins have set one). `ctx` comes from the verified token, so no
 * argument can ask for another company's playbook: its URI is the same for
 * every company, and what it serves is always the caller's own.
 *
 * Each part loads only when needed: a request that only reads the shared
 * skill never touches the database. Nothing is kept between requests.
 */
function sourceFor(ctx: TenantContext): SkillSource {
  let shared: Promise<ServedSkill[]> | undefined;
  let playbook: Promise<ServedSkill | null> | undefined;
  const loadShared = () => (shared ??= Promise.all(Object.entries(SHARED_SKILLS).map(([name, files]) => serve(name, files))));
  const loadPlaybook = () =>
    (playbook ??= getPlaybook(ctx).then((p) => (p ? serve(PLAYBOOK_SKILL_NAME, renderPlaybookSkill(p)) : null)));
  // Only a URI under the playbook's folder needs the database.
  const isPlaybookUri = (uri: string) => uri.startsWith(`skill://${SKILL_PREFIX}/${PLAYBOOK_SKILL_NAME}/`);
  const candidates = async (uri?: string): Promise<ServedSkill[]> => {
    if (uri !== undefined && !isPlaybookUri(uri)) return loadShared();
    const [s, p] = await Promise.all([loadShared(), loadPlaybook()]);
    return p ? [...s, p] : s;
  };

  return {
    // Few skills, so one page holds them all.
    async list() {
      return { skills: (await candidates()).map((s) => s.entry) };
    },
    // Answers for any skill this caller may see; undefined -> -32602 Unknown skill.
    async get(uri) {
      return (await candidates(uri)).find((s) => s.entry.uri === uri)?.entry;
    },
    // Only files listed in one of this caller's manifests are served.
    async read(uri) {
      for (const s of await candidates(uri)) {
        const text = s.files.get(uri);
        if (text !== undefined) return { text, mimeType: uri.endsWith(".md") ? "text/markdown" : "text/plain" };
      }
      return undefined;
    },
    // Each SKILL.md also appears in resources/list, so a client without the
    // extension (or the MCP Inspector) can still find and read the skills.
    async listResources() {
      return (await candidates()).map((s) => ({
        uri: s.entry.uri,
        name: s.entry.frontmatter.name,
        description: s.entry.frontmatter.description,
        mimeType: "text/markdown",
      }));
    },
  };
}

/** The skills extension for one request's server: call `.attach(server)` before it connects. */
export function createSkills(ctx: TenantContext): SkillsExtension {
  return new SkillsExtension({ source: sourceFor(ctx), cacheHint: SKILLS_CACHE });
}
