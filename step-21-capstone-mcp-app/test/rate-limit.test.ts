import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { userState } from "../src/state";
import { CALL_LIMIT, WRITE_LIMIT, WRITE_WINDOW_MS } from "../src/state/user-state";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool, request } from "./rpc";

// The write limit: at most 20 write-tool calls per user, per company, in any
// 60 seconds, counted exactly even when calls arrive together.

const WIDGET = "ui://stockroom/plan-usage.html";

type Who = { orgId: string; userId: string };

/** Uses up n calls, all made `ageMs` ago. */
const used = (who: Who, n: number, ageMs = 0) =>
  runInDurableObject(userState(who), (_instance, ctx) => {
    for (let i = 0; i < n; i++) ctx.storage.sql.exec("INSERT INTO calls (kind, called_at) VALUES ('write', ?)", Date.now() - ageMs);
  });

describe("takeWriteCall", () => {
  it("25 calls at the same moment: exactly 20 get through", async () => {
    const who = { orgId: "org_limit", userId: "together" };
    const results = await Promise.all(Array.from({ length: 25 }, () => userState(who).takeWriteCall()));
    expect(results.filter((r) => r.allowed)).toHaveLength(WRITE_LIMIT);
  });

  it("says how long to wait, and lets the next call through once the oldest call is a minute old", async () => {
    const who = { orgId: "org_limit", userId: "waiting" };
    await used(who, 1, WRITE_WINDOW_MS - 10_000); // leaves the window in 10 seconds
    await used(who, WRITE_LIMIT - 1);
    const refused = await userState(who).takeWriteCall();
    if (refused.allowed) throw new Error("should be refused");
    expect(refused.retryAfterSeconds).toBeGreaterThan(5);
    expect(refused.retryAfterSeconds).toBeLessThanOrEqual(10);

    // Ten seconds later (every call moved back by ten): one place is free, and only one.
    await runInDurableObject(userState(who), (_instance, ctx) => {
      ctx.storage.sql.exec("UPDATE calls SET called_at = called_at - 10000");
    });
    expect((await userState(who).takeWriteCall()).allowed).toBe(true);
    expect((await userState(who).takeWriteCall()).allowed).toBe(false);
  });

  it("refused calls don't make the wait longer", async () => {
    const who = { orgId: "org_limit", userId: "impatient" };
    await used(who, WRITE_LIMIT, WRITE_WINDOW_MS - 30_000);
    for (let i = 0; i < 5; i++) await userState(who).takeWriteCall();
    const refused = await userState(who).takeWriteCall();
    expect(refused.allowed ? 0 : refused.retryAfterSeconds).toBeLessThanOrEqual(30);
  });

  it("one user's calls don't use up a colleague's limit, or their own in another company", async () => {
    await used({ orgId: "org_limit", userId: "busy" }, WRITE_LIMIT);
    expect((await userState({ orgId: "org_limit", userId: "busy" }).takeWriteCall()).allowed).toBe(false);
    expect((await userState({ orgId: "org_limit", userId: "colleague" }).takeWriteCall()).allowed).toBe(true);
    expect((await userState({ orgId: "org_other", userId: "busy" }).takeWriteCall()).allowed).toBe(true);
  });
});

describe("over MCP", () => {
  let user: TestUser;
  beforeAll(async () => {
    user = await signUpTestUser("Rate limited");
  });

  /** Valid input for every write tool, so only the limit can stop the call. */
  const WRITES: Record<string, object> = {
    invite_member: { email: "new.person@example.com" },
    remove_member: { email: "nobody@example.com" },
    update_company_settings: { currency: "USD" },
    upgrade_plan: { plan: "pro" },
    record_stock_movement: { product_id: 1, kind: "received", quantity: 1 },
    record_stock_counts: { counts: [{ product_id: 1, counted: 1 }] },
    save_draft_order: { supplier_id: 1, lines: [{ product_id: 1, quantity: 1 }] },
    receive_delivery: { order_number: "PO-1001" },
    place_purchase_order: { order_number: "PO-1001" },
    cancel_purchase_order: { order_number: "PO-1001" },
    save_products: { products: [{ name: "Limited", unit: "piece" }] },
    save_supplier: { name: "Limited" },
  };

  it("stops EVERY write tool, with a message that says when to try again", async () => {
    const { tools } = (await everyTool(user.token));
    const writers = tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    // A new write tool fails here until it is added to WRITES.
    expect(writers.sort()).toEqual(Object.keys(WRITES).sort());

    await used(user, WRITE_LIMIT);
    for (const [tool, args] of Object.entries(WRITES)) {
      // Keep the window full however slow the calls are.
      await runInDurableObject(userState(user), (_instance, ctx) => {
        ctx.storage.sql.exec("UPDATE calls SET called_at = ?", Date.now());
      });
      const { result } = await callTool(tool, args, user.token);
      expect(result.isError, tool).toBe(true);
      expect(result.content[0].text, tool).toMatch(new RegExp(`^Rate limit reached: .*${tool} did nothing .*Try ${tool} again in \\d+ seconds?`));
    }
    // Really nothing happened.
    const invited = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?1").bind(user.orgId).first<{ n: number }>();
    expect(invited!.n).toBe(0);
    expect((await callTool("show_stock", {}, user.token)).result.structuredContent.products).toEqual([]);
  });

  /** Uses up n calls of any kind just now. */
  const usedCalls = (who: Who, n: number) =>
    runInDurableObject(userState(who), (_instance, ctx) => {
      for (let i = 0; i < n; i++) ctx.storage.sql.exec("INSERT INTO calls (kind, called_at) VALUES ('any', ?)", Date.now());
    });
  const forget = (who: Who) => runInDurableObject(userState(who), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));

  it("the limit on all calls stops any method, and says when to try again", async () => {
    await usedCalls(user, CALL_LIMIT);
    // For a tool, where the model reads it.
    const tool = await callTool("whoami", {}, user.token);
    expect(tool.result).toMatchObject({ isError: true, content: [{ text: expect.stringMatching(/^Rate limit reached: at most 120 calls .*Try again in \d+ second/) }] });
    // For everything else, as HTTP says it.
    for (const [method, params, name] of [["tools/list", {}], ["resources/list", {}], ["resources/read", { uri: WIDGET }, WIDGET]] as const) {
      const res = await request(7, method, params, name, user.token);
      expect(res.status, method).toBe(429);
      expect(Number(res.headers.get("Retry-After")), method).toBeGreaterThan(0);
      expect(await res.json(), method).toMatchObject({ id: 7, error: { message: expect.stringContaining("Rate limit reached") } });
    }
    // A colleague's calls have a count of their own.
    expect((await userState({ orgId: user.orgId, userId: "colleague" }).takeCalls()).allowed).toBe(true);
    await forget(user);
    expect((await callTool("whoami", {}, user.token)).result.isError).toBeFalsy();
  });

  it("several calls in one request each count, and a refused request uses up nothing", async () => {
    const who = { orgId: "org_limit", userId: "batch" };
    expect((await userState(who).takeCalls(CALL_LIMIT - 1)).allowed).toBe(true);
    expect((await userState(who).takeCalls(2)).allowed).toBe(false);
    expect((await userState(who).takeCalls(1)).allowed).toBe(true);
  });

  it("read-only tools keep working, and don't count", async () => {
    await used(user, WRITE_LIMIT);
    expect((await callTool("get_company_settings", {}, user.token)).result.isError).toBeFalsy();
    expect((await callTool("whoami", {}, user.token)).result.isError).toBeFalsy();
    await runInDurableObject(userState(user), (_instance, ctx) => {
      expect(ctx.storage.sql.exec("SELECT count(*) AS n FROM calls WHERE kind = 'write'").one().n).toBe(WRITE_LIMIT);
    });
  });

  it("30 write calls sent over MCP at the same moment: exactly 20 get through", async () => {
    // Promise.all starts every request before any has an answer, so this is
    // truly parallel. Chat clients often aren't: they may send "parallel"
    // calls one after another, slowly enough for old calls to leave the window.
    await forget(user);
    const start = Date.now();
    const results = await Promise.all(Array.from({ length: 30 }, () => callTool("upgrade_plan", { plan: "pro" }, user.token)));
    // Within one window, so no place can have freed up meanwhile.
    expect(Date.now() - start).toBeLessThan(WRITE_WINDOW_MS);
    const refused = results.filter((r) => r.result.content[0].text.startsWith("Rate limit reached"));
    expect(results.length - refused.length).toBe(WRITE_LIMIT);
    for (const r of refused) expect(r.result.content[0].text).toMatch(/Try upgrade_plan again in \d+ seconds?/);
  });

  it("three write calls at once with one place left: one gets through", async () => {
    await forget(user);
    await used(user, WRITE_LIMIT - 1);
    const results = await Promise.all([1, 2, 3].map(() => callTool("invite_member", { email: "last.place@example.com" }, user.token)));
    expect(results.filter((r) => r.result.content[0].text.startsWith("NOT DONE YET"))).toHaveLength(1);
  });
});
