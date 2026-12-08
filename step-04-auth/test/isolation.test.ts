import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { rpc } from "./rpc";

// Each user sees and changes only their own notes, and only admins can list
// a company's members.

const call = (user: TestUser, tool: string, args: object = {}) =>
  rpc(1, "tools/call", { name: tool, arguments: args }, tool, user.token);

async function createNoteAs(user: TestUser, title: string): Promise<string> {
  const res = await call(user, "create_note", { title, body: `${title} body` });
  return res.result.structuredContent.id;
}

/** Adds `user` to `admin`'s company as a plain member, and returns a token for that company. */
async function joinAsMember(user: TestUser, admin: TestUser): Promise<TestUser> {
  await env.AUTH_DB.prepare(
    "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)",
  )
    .bind(crypto.randomUUID(), admin.orgId, user.userId, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
}

describe("per-user notes", () => {
  it("stores notes under org:<orgId>:user:<userId>:note:<noteId>", async () => {
    const ana = await signUpTestUser("Ana");
    const id = await createNoteAs(ana, "Ana's key check");
    const stored = await env.NOTES.get(`org:${ana.orgId}:user:${ana.userId}:note:${id}`);
    expect(stored).not.toBeNull();
    expect(await env.NOTES.get(`note:${id}`)).toBeNull();
  });

  it("doesn't let another user read, list or delete my note, even knowing its ID", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await signUpTestUser("Bo");
    const id = await createNoteAs(ana, "Ana's secret");

    const read = await call(bo, "get_note", { id });
    expect(read.result.isError).toBe(true);
    expect(read.result.content[0].text).toContain("No note has the ID");

    const list = await call(bo, "list_notes");
    expect(list.result.structuredContent.notes.map((n: { id: string }) => n.id)).not.toContain(id);

    const del = await call(bo, "delete_note", { id });
    expect(del.result.isError).toBe(true);

    const resource = await rpc(1, "resources/read", { uri: `note://${id}` }, `note://${id}`, bo.token);
    expect(resource.error).toBeDefined();

    // Ana still has it.
    const mine = await call(ana, "get_note", { id });
    expect(mine.result.structuredContent.title).toBe("Ana's secret");
  });

  it("keeps notes apart for two people in the same company too", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await joinAsMember(await signUpTestUser("Bo"), ana);
    const id = await createNoteAs(ana, "Only for Ana");
    const read = await call(bo, "get_note", { id });
    expect(read.result.isError).toBe(true);
  });
});

describe("list_company_members (admin only)", () => {
  it("lists the company's members for an admin", async () => {
    const ana = await signUpTestUser("Ana");
    await joinAsMember(await signUpTestUser("Bo"), ana);
    const res = await call(ana, "list_company_members");
    const members = res.result.structuredContent.members as { name: string; role: string }[];
    expect(members.map((m) => [m.name, m.role])).toEqual([
      ["Ana", "admin"],
      ["Bo", "member"],
    ]);
  });

  it("refuses a member with a 403-style error", async () => {
    const ana = await signUpTestUser("Ana");
    const bo = await joinAsMember(await signUpTestUser("Bo"), ana);
    const res = await call(bo, "list_company_members");
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toMatch(/^403 Forbidden/);
    expect(res.result.structuredContent).toBeUndefined();
  });
});
