import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool } from "./rpc";

/**
 * add_policy_document over MCP: admin-only, one passage per rule, replaces
 * the company's previous version in one transaction, and never touches
 * another company's document with the same id.
 */

interface People {
  admin: TestUser;
  /** A plain member of the admin's company. */
  member: TestUser;
  /** The admin of another company. */
  other: TestUser;
}

let setup: Promise<People> | undefined;
const people = () =>
  (setup ??= (async () => {
    const [admin, person, other] = await Promise.all([signUpTestUser("Policy admin"), signUpTestUser("Policy member"), signUpTestUser("Other admin")]);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), admin.orgId, person.userId, new Date().toISOString())
      .run();
    const member = { userId: person.userId, orgId: admin.orgId, token: await accessTokenFor(person.userId, admin.orgId) };
    return { admin, member, other };
  })());

beforeAll(async () => {
  await people();
}, 300_000);

const add = async (user: TestUser, args: object) => (await callConfirmed("add_policy_document", args, user.token)).result;

/** A company's stored copy of a document, read by the owner. */
const stored = (orgId: string, documentId: string) =>
  withOwnerDb(async (db) => ({
    doc: (await db.query("SELECT title, version, created_by FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, documentId])).rows[0],
    passages: (
      await db.query("SELECT line, content FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line", [orgId, documentId])
    ).rows,
  }));

const RETURNS_V1 = "1. Unopened goods may be returned within 30 days.\n2. Opened goods may be returned only if faulty.";
const RETURNS_V2 = "1. Unopened goods may be returned within 21 days.\n2. Opened goods may be returned only if faulty.";

describe("add_policy_document", () => {
  it("refuses a member with a 403 and writes nothing", async () => {
    const { member, admin } = await people();
    const res = await add(member, { document_id: "member-try", title: "Returns", text: RETURNS_V1 });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/403 Forbidden: only company admins/);
    expect((await stored(admin.orgId, "member-try")).doc).toBeUndefined();
  });

  it("creates, skips an identical resend, then replaces as version 2 in one go", async () => {
    const { admin } = await people();
    const created = await add(admin, { document_id: "returns", title: "Returns", text: RETURNS_V1 });
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent).toEqual({ document_id: "returns", title: "Returns", version: 1, passages: 2, status: "created" });

    const again = await add(admin, { document_id: "returns", title: "Returns", text: RETURNS_V1 });
    expect(again.structuredContent).toMatchObject({ version: 1, status: "unchanged" });

    const replaced = await add(admin, { document_id: "returns", title: "Returns", text: RETURNS_V2 });
    expect(replaced.structuredContent).toMatchObject({ version: 2, passages: 2, status: "replaced" });
    const now = await stored(admin.orgId, "returns");
    expect(now.doc).toEqual({ title: "Returns", version: 2, created_by: admin.userId });
    expect(now.passages).toEqual([
      { line: 1, content: "1. Unopened goods may be returned within 21 days." },
      { line: 2, content: "2. Opened goods may be returned only if faulty." },
    ]);

    // Search finds the new rule, and the old one is gone.
    const found = (await callTool("search_sales_policy", { question: "How many days to return unopened goods?" }, admin.token)).result;
    expect(found.structuredContent.passages[0]).toMatchObject({ document_id: "returns", line: 1, citation: "Returns, line 1" });
    expect(JSON.stringify(found)).not.toContain("30 days");
  });

  it("leaves another company's document with the same id alone", async () => {
    const { admin, other } = await people();
    await add(other, { document_id: "credit-terms", title: "Credit terms", text: "1. Other company: net 60." });
    await add(admin, { document_id: "credit-terms", title: "Credit terms", text: "1. Our company: net 30." });
    await add(admin, { document_id: "credit-terms", title: "Credit terms", text: "1. Our company: net 15." });
    expect(await stored(other.orgId, "credit-terms")).toEqual({
      doc: { title: "Credit terms", version: 1, created_by: other.userId },
      passages: [{ line: 1, content: "1. Other company: net 60." }],
    });
    expect((await stored(admin.orgId, "credit-terms")).doc.version).toBe(2);
  });

  it("refuses documents that are too large, have too many rules, or aren't numbered rules", async () => {
    const { admin } = await people();
    const tooLong = await add(admin, { document_id: "big", title: "Big", text: `1. ${"x".repeat(20_000)}` });
    expect(tooLong.isError).toBe(true);
    expect(tooLong.content[0].text).toMatch(/too large: at most 20,000 characters/);

    const manyRules = Array.from({ length: 51 }, (_, i) => `${i + 1}. Rule ${i + 1}.`).join("\n");
    const tooMany = await add(admin, { document_id: "many", title: "Many", text: manyRules });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.content[0].text).toMatch(/Nothing was saved: the document has 51 rules, and the limit is 50/);

    const longRule = await add(admin, { document_id: "long-rule", title: "Long", text: `1. ${"y".repeat(1000)}` });
    expect(longRule.content[0].text).toMatch(/Nothing was saved. Line 1 is 1003 characters/);

    const prose = await add(admin, { document_id: "prose", title: "Prose", text: "Customers can return things sometimes." });
    expect(prose.content[0].text).toMatch(/Nothing was saved. Line 1 is not a numbered rule/);

    const badId = await add(admin, { document_id: "Bad Id!", title: "X", text: "1. x" });
    expect(badId.isError).toBe(true);
    expect(badId.content[0].text).toMatch(/document_id must be lowercase letters/);

    for (const id of ["big", "many", "long-rule", "prose"]) expect((await stored(admin.orgId, id)).doc, id).toBeUndefined();
  });
});
