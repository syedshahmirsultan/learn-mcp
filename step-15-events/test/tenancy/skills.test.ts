import { beforeAll, describe, expect, it } from "vitest";
import { rpc } from "../rpc";
import { companies, expectNoneOf, playbookFor, type Company } from "./companies";

beforeAll(async () => {
  await companies();
}, 600_000);

// Skills over MCP across companies: A (shared tier) and B (dedicated tier)
// each have a company playbook with their own marker in every item. Each
// company's people, admin and member alike, must get only their own playbook
// through skills/list, skills/get and resources/read, and every result must
// be cached as private.

const PLAYBOOK = "skill://stockroom/company-playbook/SKILL.md";
const markerOf = (c: Company) => c.product.split(" ")[0];

for (const [label, pick] of [
  ["A (shared) and B (dedicated)", (c: { a: Company; b: Company }) => [c.a, c.b] as const],
  ["B (dedicated) and A (shared)", (c: { a: Company; b: Company }) => [c.b, c.a] as const],
] as const) {
  // Up to a dozen calls per test, each with its own Neon connection: more than the default minute.
  describe(`skills, ${label}`, { timeout: 180_000 }, () => {
    it("skills/list shows each person only their own company's playbook, cached as private", async () => {
      const [me, them] = pick(await companies());
      for (const caller of [me.admin, me.member]) {
        const res = await rpc(1, "skills/list", {}, undefined, caller.token);
        expect(res.result.cacheScope).toBe("private");
        expect(res.result.skills.map((s: { uri: string }) => s.uri).sort()).toEqual(
          ["skill://stockroom/company-playbook/SKILL.md", "skill://stockroom/monthly-sales-review/SKILL.md", "skill://stockroom/sales-event-follow-up/SKILL.md"].sort(),
        );
        expectNoneOf(them, res, "skills/list");
      }
    });

    it("skills/get and resources/read of the playbook return their own, never the other company's", async () => {
      const [me, them] = pick(await companies());
      const own = playbookFor(markerOf(me));
      for (const caller of [me.admin, me.member]) {
        const got = await rpc(2, "skills/get", { uri: PLAYBOOK }, undefined, caller.token);
        expect(got.result.cacheScope).toBe("private");
        expectNoneOf(them, got, "skills/get");

        const read = await rpc(3, "resources/read", { uri: PLAYBOOK }, PLAYBOOK, caller.token);
        expect(read.result.cacheScope).toBe("private");
        expectNoneOf(them, read, "resources/read");
        for (const item of Object.values(own).flat()) expect(read.result.contents[0].text).toContain(JSON.stringify(item));
      }
    });

    it("the two companies' playbooks have different digests at the same URI", async () => {
      const [me, them] = pick(await companies());
      const digest = async (c: Company) =>
        (await rpc(4, "skills/get", { uri: PLAYBOOK }, undefined, c.admin.token)).result.skill.resources[0].digest;
      expect(await digest(me)).not.toBe(await digest(them));
    });

    it("guessed playbook URIs naming the other company are not found", async () => {
      const [me, them] = pick(await companies());
      for (const uri of [
        `skill://stockroom/${them.admin.orgId}/company-playbook/SKILL.md`,
        `skill://stockroom/company-playbook/${them.admin.orgId}/SKILL.md`,
        `skill://${them.admin.orgId}/company-playbook/SKILL.md`,
        `skill://stockroom/company-playbook/SKILL.md?org_id=${them.admin.orgId}`,
      ]) {
        const got = await rpc(5, "skills/get", { uri }, undefined, me.admin.token);
        expect(got.result).toBeUndefined();
        expectNoneOf(them, got, `skills/get ${uri}`, uri);
        const read = await rpc(6, "resources/read", { uri }, uri, me.admin.token);
        expect(read.result).toBeUndefined();
        expectNoneOf(them, read, `resources/read ${uri}`, uri);
      }
    });
  });
}
