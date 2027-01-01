import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { audited, AuditUnavailableError, recordAudit } from "../src/audit";
import { forTenant } from "../src/db/tenant";
import { userState } from "../src/state";
import { WRITE_LIMIT } from "../src/state/user-state";
import type { TenantContext } from "../src/tenant";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, request } from "./rpc";
import { seedDemoInto } from "./sales";

// The audit log (src/audit.ts, migration 0021): who called what, when, and
// how it ended, and nothing else.

let ana: TestUser; // admin
let ben: TestUser; // member of Ana's company
beforeAll(async () => {
  [ana, ben] = await Promise.all([signUpTestUser("Ana (audit)"), signUpTestUser("Ben (audit)")]);
  await seedDemoInto(ana.orgId);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), ana.orgId, ben.userId, new Date().toISOString())
    .run();
  ben = { ...ben, orgId: ana.orgId, token: await accessTokenFor(ben.userId, ana.orgId) };
}, 120_000);
afterEach(() => void vi.restoreAllMocks());

type Row = { actor_type: string; actor: string; action: string; result: string; client_id: string | null; request_id: string; at: Date };
/** The company's rows, read as the owner: the server itself can't. */
const rows = async (who: TestUser, action: string): Promise<Row[]> =>
  (await withOwnerDb((db) => db.query("SELECT * FROM audit_log WHERE org_id = $1 AND actor = $2 AND action = $3 ORDER BY id", [who.orgId, who.userId, action]))).rows;
/** The last row is saved after the answer has gone out, so wait for it. */
const results = async (who: TestUser, action: string, expected: string[]) => {
  await vi.waitFor(async () => expect((await rows(who, action)).map((r) => r.result).sort()).toEqual([...expected].sort()), { timeout: 30_000, interval: 1_000 });
  return rows(who, action);
};

const NEW_PERSON = "new.person@private.example";

describe("every tool call", { timeout: 120_000 }, () => {
  it("that reads leaves one row: who, what, when, through which app, and how it ended", async () => {
    const before = Date.now();
    await callTool("list_orders", { customer: "Khan" }, ana.token);
    const [row] = await results(ana, "list_orders", ["ok"]);
    expect(row).toMatchObject({ actor_type: "user", client_id: "test-client", request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(Math.abs(row.at.getTime() - before)).toBeLessThan(120_000);
  });

  it("that can change something is recorded before it runs, and again when it has ended", async () => {
    await callConfirmed("invite_member", { email: NEW_PERSON }, ana.token);
    // Two calls: the first only asked for a confirmation.
    const saved = await results(ana, "invite_member", ["started", "asked", "started", "ok"]);
    const byRequest = Map.groupBy(saved, (r) => r.request_id);
    expect([...byRequest.values()].map((pair) => pair.map((r) => r.result).join(", ")).sort()).toEqual(["started, asked", "started, ok"]);
  });

  it("that is refused says why: the role, the app's scopes, the limit, or an error", async () => {
    await callTool("remove_member", { email: NEW_PERSON }, ben.token);
    await results(ben, "remove_member", ["started", "forbidden"]);

    const readOnly = await accessTokenFor(ben.userId, ben.orgId, undefined, undefined, { scope: "sales:read" });
    await request(1, "tools/call", { name: "clear_draft", arguments: {} }, "clear_draft", readOnly);
    await results(ben, "clear_draft", ["forbidden"]);

    await callTool("create_order", { customerEmail: "nobody@nowhere.example", items: [{ product: "Green Tea (100 bags)", quantity: 1 }] }, ben.token);
    await results(ben, "create_order", ["started", "error"]);

    await runInDurableObject(userState(ben), (_instance, ctx) => {
      for (let i = 0; i < WRITE_LIMIT; i++) ctx.storage.sql.exec("INSERT INTO write_calls (called_at) VALUES (?)", Date.now());
    });
    await callTool("add_to_draft", { orderDate: "2026-01-15" }, ben.token);
    await results(ben, "add_to_draft", ["started", "rate_limited"]);
  });

  it("leaves out what was asked and answered: no email, name, order or token", async () => {
    const all = JSON.stringify((await withOwnerDb((db) => db.query("SELECT * FROM audit_log WHERE org_id = $1", [ana.orgId]))).rows);
    expect(all).toContain("invite_member");
    expect(all).not.toMatch(/@|Khan|Green Tea|SO-\d|eyJ/);
    // And there is no column it could go into.
    const { rows: columns } = await withOwnerDb((db) => db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'audit_log' ORDER BY ordinal_position"));
    expect(columns.map((c) => c.column_name)).toEqual(["org_id", "id", "at", "actor_type", "actor", "action", "result", "client_id", "request_id"]);
  });
});

describe("when a row can't be saved", { timeout: 60_000 }, () => {
  // A request ID the table refuses stands in for a log that is out of reach.
  const broken = (): TenantContext => ({ orgId: ana.orgId, userId: ana.userId, role: "admin", tier: "shared", placement: { tier: "shared" }, plan: "team", requestId: "x".repeat(101) });

  it("a change is not made", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const work = vi.fn(async () => "changed");
    await expect(audited(broken(), "a_change", true, work)).rejects.toThrow(AuditUnavailableError);
    expect(work).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalled();
  });

  it("a read still answers, and the row's facts go to the Worker's logs", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await audited(broken(), "a_read", false, async () => "answer")).toBe("answer");
    await vi.waitFor(() => expect(logged).toHaveBeenCalledWith("audit row not saved", expect.objectContaining({ userId: ana.userId, action: "a_read", result: "ok" })), { timeout: 30_000 });
  });
});

describe("the log is append-only", { timeout: 60_000 }, () => {
  const asServer = (sql: string) => forTenant({ orgId: ana.orgId, placement: { tier: "shared" } }, (db) => db.query(sql));

  it.each([
    ["read", "SELECT * FROM audit_log"],
    ["change", "UPDATE audit_log SET result = 'ok'"],
    ["delete", "DELETE FROM audit_log"],
    ["backdate", "INSERT INTO audit_log (org_id, at, actor_type, actor, action, result, request_id) VALUES (current_setting('app.tenant_id'), '2020-01-01', 'user', 'x', 'x', 'ok', 'x')"],
  ])("the server can't %s a row", async (_what, sql) => {
    await expect(asServer(sql)).rejects.toThrow(/permission denied/);
  });

  it("the server can't write into another company's log", async () => {
    await expect(
      forTenant({ orgId: ana.orgId, placement: { tier: "shared" } }, (db) => recordAudit(db, "org_other", { by: { userId: "x", requestId: "x" }, action: "x", result: "ok" })),
    ).rejects.toThrow(/row-level security/);
  });
});
