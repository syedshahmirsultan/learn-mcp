import { runInDurableObject } from "cloudflare:test";
import { env, tracing } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { currentCall, errorType, type CurrentCall } from "../src/observe/current-call";
import { inSpan } from "../src/observe/spans";
import { outcomeOf } from "../src/observe/tool-calls";
import { userState } from "../src/state";
import { CALL_LIMIT, WRITE_LIMIT } from "../src/state/user-state";
import { guard } from "../src/tools/errors";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool, request, rpc } from "./rpc";

// The log line and the trace of a tool call: right, complete, and with
// nothing in them that is secret or personal (OBSERVABILITY.md).

let ana: TestUser; // a manager
let ben: TestUser; // staff of Ana's company
beforeAll(async () => {
  [ana, ben] = await Promise.all([signUpTestUser("Ana Logged"), signUpTestUser("Ben Logged")]);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'staff', ?4)")
    .bind(crypto.randomUUID(), ana.orgId, ben.userId, new Date().toISOString())
    .run();
  ben = { ...ben, orgId: ana.orgId, token: await accessTokenFor(ben.userId, ana.orgId) };
}, 120_000);

let written: string[];
beforeEach(() => {
  written = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")));
  }
});
afterEach(() => void vi.restoreAllMocks());
const lines = () => written.filter((l) => l.includes('"event":"tool_call"')).map((l) => JSON.parse(l));

describe("one JSON line per tool call", { timeout: 120_000 }, () => {
  it("has the tool, the user, the time it took and the result, and no other field", async () => {
    await callTool("whoami", {}, ana.token);
    expect(lines()).toEqual([
      {
        event: "tool_call",
        tool: "whoami",
        user_id: ana.userId,
        org_id: ana.orgId,
        request_id: expect.any(String),
        client_id: expect.any(String),
        duration_ms: expect.any(Number),
        result: "ok",
        error_type: null,
      },
    ]);
    expect(lines()[0].duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("tells a user's mistake, a refusal and a question from a success", async () => {
    const readOnly = await accessTokenFor(ana.userId, ana.orgId, undefined, undefined, { scope: "inventory:read" });
    const calls: [string, object, string, string, string | null][] = [
      ["update_company_settings", { currency: "ZZZ" }, ana.token, "tool_error", "invalid_input"],
      ["remove_member", { email: "nobody@nowhere.example" }, ana.token, "tool_error", "refused"],
      ["remove_member", { email: "ana@example.com" }, ben.token, "forbidden", "role"],
      ["upgrade_plan", { plan: "pro" }, readOnly, "forbidden", "missing_scope"],
      ["invite_member", { email: "new@example.com" }, ana.token, "asked", null],
    ];
    for (const [tool, args, token, result, error_type] of calls) {
      written = [];
      await request(1, "tools/call", { name: tool, arguments: args }, tool, token).then((r) => r.text());
      expect(lines(), tool).toEqual([expect.objectContaining({ tool, result, error_type })]);
    }
  });

  it("covers the calls that never reach a tool: an unknown name, and both rate limits", async () => {
    await rpc(1, "tools/call", { name: "Ayesha_0300_1234567", arguments: {} }, "Ayesha_0300_1234567", ben.token);
    expect(lines()).toEqual([expect.objectContaining({ tool: "unknown", result: "tool_error", error_type: "unknown_tool" })]);
    expect(written.join()).not.toContain("0300");

    written = [];
    await runInDurableObject(userState(ben), (_instance, ctx) => {
      for (let i = 0; i < WRITE_LIMIT; i++) ctx.storage.sql.exec("INSERT INTO calls (kind, called_at) VALUES ('write', ?)", Date.now());
    });
    await callTool("update_company_settings", { currency: "USD" }, ben.token);
    expect(lines()).toEqual([expect.objectContaining({ tool: "update_company_settings", result: "rate_limited", error_type: "rate_limit" })]);

    written = [];
    await runInDurableObject(userState(ben), (_instance, ctx) => {
      for (let i = 0; i < CALL_LIMIT; i++) ctx.storage.sql.exec("INSERT INTO calls (kind, called_at) VALUES ('any', ?)", Date.now());
    });
    await callTool("whoami", {}, ben.token);
    expect(lines()).toEqual([expect.objectContaining({ tool: "whoami", user_id: ben.userId, result: "rate_limited", error_type: "rate_limit" })]);
  });

  it("never holds what was asked or answered: no email, name, value or token", async () => {
    await callTool("invite_member", { email: "ayesha@khanstationers.pk" }, ana.token);
    await callTool("update_company_settings", { currency: "AED", timeZone: "Asia/Muscat" }, ana.token);
    await callTool("list_company_members", {}, ana.token);
    expect(lines()).toHaveLength(3);
    // Without the random IDs: one such as 242aed2c would look like the currency.
    const said = written.join("\n").replaceAll(/"(user_id|org_id|request_id)":"[^"]*"/g, "");
    expect(said).toContain("invite_member");
    expect(said).not.toMatch(/@|khan|ayesha|Logged|AED|Muscat|eyJ/i);
  });
});

describe("the type of a server error", () => {
  const pg = Object.assign(new Error('duplicate key: "Ayesha 0300 1234567"'), { code: "23505" });
  const run = async (err: unknown) => {
    const call: CurrentCall = { requestId: "req-1", ran: true };
    const answer = await currentCall.run(call, () => guard("a_tool", async () => Promise.reject(err))({}));
    return outcomeOf(answer, call);
  };

  it("reaches the line, although the tool caught the error, and its message doesn't", async () => {
    expect(await run(pg)).toEqual({ result: "error", errorType: "postgres_23505" });
    expect(written.join()).toContain("req-1"); // the failure's own log line can be found from the call's
    expect(written.join()).not.toContain("0300");
  });

  it("stays with its own call when many run at once", async () => {
    const [a, b] = await Promise.all([run(pg), run(new TypeError("x"))]);
    expect([a.errorType, b.errorType]).toEqual(["postgres_23505", "TypeError"]);
  });

  it.each([
    [Object.assign(new Error("connect ECONNREFUSED 10.0.0.1"), { code: "ECONNREFUSED" }), "ECONNREFUSED"],
    [new Error("Query read timeout"), "timeout"],
    [Object.assign(new Error("x"), { name: "Ayesha 0300 1234567" }), "Error"],
    ["just text", "error"],
  ])("%s is %s", (err, type) => expect(errorType(err)).toBe(type));
});

describe("spans", { timeout: 120_000 }, () => {
  /** Every span that is opened, with its labels. The real span is still made. */
  function watch() {
    const spans: { name: string; labels: Record<string, unknown> }[] = [];
    const enter = tracing.enterSpan.bind(tracing) as (name: string, work: (span: any) => unknown) => unknown;
    vi.spyOn(tracing, "enterSpan").mockImplementation(((name: string, work: (span: any) => unknown) =>
      enter(name, (span) => {
        const labels: Record<string, unknown> = {};
        spans.push({ name, labels });
        const watched = {
          setAttributes: (all: object) => (Object.assign(labels, all), span.setAttributes(all)),
          setAttribute: (key: string, value: unknown) => ((labels[key] = value), span.setAttribute(key, value)),
          setStatus: (status: object) => span.setStatus(status),
        };
        return work(watched);
      })) as never);
    return spans;
  }

  it("a tool call has a span of its own, with the database's inside it", async () => {
    const spans = watch();
    await callTool("get_company_settings", {}, ana.token);
    const names = spans.map((s) => s.name);
    expect(names).toContain("tools/call get_company_settings");
    expect(names.indexOf("db transaction")).toBeGreaterThan(names.indexOf("tools/call get_company_settings"));
    expect(names).toContain("db connect");
    expect(spans.find((s) => s.name === "tools/call get_company_settings")!.labels).toMatchObject({ "gen_ai.tool.name": "get_company_settings", "app.result": "ok", "app.request_id": lines()[0].request_id });
    expect(JSON.stringify(spans)).not.toMatch(/@|khan|eyJ|postgres:\/\//i);
  });

  it("keeps only the type of an error, and passes the error on", async () => {
    const spans = watch();
    const err = Object.assign(new Error("Key (email)=(ayesha@khan.pk) exists"), { code: "23505" });
    await expect(inSpan("a step", { "app.count": 2 }, () => Promise.reject(err))).rejects.toBe(err);
    expect(spans).toEqual([{ name: "a step", labels: { "app.count": 2, "error.type": "postgres_23505" } }]);
  });
});
