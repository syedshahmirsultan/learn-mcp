import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool } from "./rpc";
import { saveSettings } from "./two-companies";

/**
 * TWO USERS OF ONE COMPANY, over MCP. The database rules keep COMPANIES apart
 * (test/tenancy), and can't help here: Ana and Bo share one org_id, so only
 * the server's own code keeps what is Ana's from Bo. Both are staff.
 *
 * Shared on purpose: the company's records. Personal: who you are, your limits
 * (test/rate-limit.test.ts) and your confirmations (test/confirmation.test.ts).
 */
let ana: TestUser;
let bo: TestUser;

const call = async (who: TestUser, tool: string, args: object = {}) => (await callTool(tool, args, who.token)).result;

beforeAll(async () => {
  const [manager, ...people] = await Promise.all(["Two users manager", "Ana", "Bo"].map((name) => signUpTestUser(name)));
  await saveSettings(manager, { currency: "PKR", timeZone: "Asia/Karachi" });
  [ana, bo] = await Promise.all(
    people.map(async ({ userId }) => {
      await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
        .bind(crypto.randomUUID(), manager.orgId, userId, new Date().toISOString())
        .run();
      return { userId, orgId: manager.orgId, token: await accessTokenFor(userId, manager.orgId) };
    }),
  );
}, 600_000);

describe("two users of one company", () => {
  it("share the company's records (so the checks below aren't passing because Bo sees nothing)", async () => {
    const [hers, his] = await Promise.all([ana, bo].map((who) => call(who, "get_company_settings")));
    expect(hers.structuredContent.settings.currency).toBe("PKR");
    expect(his.structuredContent).toEqual(hers.structuredContent);
  });

  it("no tool tells Bo about Ana", async () => {
    const email = (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(ana.userId).first<{ email: string }>())!.email;
    for (const { name } of (await everyTool(bo.token)).tools) {
      const text = JSON.stringify(await call(bo, name));
      for (const hers of [ana.userId, email]) expect(text, name).not.toContain(hers);
    }
  });

  it("calling at the same moment, each gets their own answer", async () => {
    const callers = Array.from({ length: 10 }, (_, i) => (i % 2 ? ana : bo));
    const answers = await Promise.all(callers.map((who) => call(who, "whoami")));
    expect(answers.map((r) => r.structuredContent.userId)).toEqual(callers.map((who) => who.userId));
  });
});
