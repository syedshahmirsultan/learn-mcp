import { describe, expect, it } from "vitest";
import { rpc } from "./rpc";
import { SHARED_SKILLS } from "../src/skills";
import { renderPlaybookSkill } from "../src/skills/company-playbook";

// Skills over MCP (io.modelcontextprotocol/skills), over the modern
// (2026-07-28) protocol, through the Worker's own fetch handler.

const SKILL = "skill://stockroom/monthly-sales-review/SKILL.md";
const TEMPLATE = "skill://stockroom/monthly-sales-review/references/review-template.md";

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("skills extension", () => {
  it("is declared in server/discover", async () => {
    const res = await rpc(1, "server/discover", {});
    const caps = res.result.capabilities;
    expect(caps.resources).toBeDefined();
    expect(caps.extensions?.["io.modelcontextprotocol/skills"]).toBeDefined();
  });

  it("lists monthly-sales-review with a complete manifest, cached as private", async () => {
    const res = await rpc(2, "skills/list", {});
    expect(res.result.cacheScope).toBe("private");
    expect(res.result.ttlMs).toBe(60_000);
    const skill = res.result.skills.find((s: { uri: string }) => s.uri === SKILL);
    expect(skill.frontmatter.name).toBe("monthly-sales-review");
    expect(skill.frontmatter.description).toMatch(/monthly sales review/i);
    expect(skill.frontmatter.metadata.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(skill.resources.map((r: { uri: string }) => r.uri).sort()).toEqual([SKILL, TEMPLATE].sort());
  });

  it("gets one skill by URI, and refuses an unknown one", async () => {
    const got = await rpc(3, "skills/get", { uri: SKILL });
    expect(got.result.cacheScope).toBe("private");
    expect(got.result.skill.uri).toBe(SKILL);

    const unknown = await rpc(4, "skills/get", { uri: "skill://stockroom/no-such-skill/SKILL.md" });
    expect(unknown.result).toBeUndefined();
    expect(unknown.error.code).toBe(-32602);
  });

  it("serves each file through resources/read, matching its digest and size", async () => {
    const listed = await rpc(5, "skills/list", {});
    const skill = listed.result.skills.find((s: { uri: string }) => s.uri === SKILL);
    for (const file of skill.resources as { uri: string; digest: string; size: number }[]) {
      const read = await rpc(6, "resources/read", { uri: file.uri }, file.uri);
      expect(read.result.cacheScope).toBe("private");
      const [content] = read.result.contents;
      expect(content.mimeType).toBe("text/markdown");
      expect(await sha256(content.text)).toBe(file.digest);
      expect(new TextEncoder().encode(content.text).byteLength).toBe(file.size);
    }
  });

  it("serves no file outside a skill's manifest", async () => {
    const uri = "skill://stockroom/monthly-sales-review/references/secret.md";
    const read = await rpc(7, "resources/read", { uri }, uri);
    expect(read.result).toBeUndefined();
    expect(read.error).toBeDefined();
  });

  it("lists each SKILL.md in resources/list, for clients without the extension", async () => {
    const listed = await rpc(8, "resources/list", {});
    expect(listed.result.resources).toContainEqual(expect.objectContaining({ uri: SKILL, mimeType: "text/markdown" }));
  });

  // Skills and tools are versioned together: a renamed or removed tool must
  // fail here, not in a client after release.
  it("names only tools the server offers", async () => {
    const tools = new Set(((await rpc(9, "tools/list", {})).result.tools as { name: string }[]).map((t) => t.name));
    const playbook = renderPlaybookSkill({ salesTargets: [], productTerms: [], signOffSteps: [], updatedAt: "2026-12-11T00:00:00Z" });
    for (const [skill, files] of Object.entries({ ...SHARED_SKILLS, "company-playbook": playbook })) {
      const named = new Set(Object.values(files).flatMap((text) => [...text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1])));
      expect(named.size, `${skill} names no tools`).toBeGreaterThan(0);
      for (const tool of named) expect(tools.has(tool), `${skill} names ${tool}, which the server doesn't offer`).toBe(true);
    }
  });
});
