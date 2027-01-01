import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createAuth } from "../src/auth/create-auth";
import { describeError, errorText, withoutSecrets } from "../src/redact";
import { logFailure } from "../src/tools/errors";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool, rpc } from "./rpc";

// No secret in code, logs, errors or tool results (SECURITY.md, R9).

const PASSWORD = "s3cret-Passw0rd-xyz";
const JWT = `eyJhbGciOiJFZERTQSJ9.${"a".repeat(40)}.${"b".repeat(40)}`;

let ana: TestUser;
beforeAll(async () => void (ana = await signUpTestUser("Ana (secrets)")), 60_000);
afterEach(() => void vi.restoreAllMocks());

/** Everything the code logs, as one text. */
function capture() {
  const lines: unknown[][] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args));
  }
  return () => lines.map((l) => l.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" ")).join("\n");
}

describe("errors", () => {
  it.each([
    ["a connection string", `connect failed: postgresql://stockroom_app:${PASSWORD}@ep-x.neon.tech/neondb`],
    ["an Authorization header", `bad header: Bearer ${PASSWORD}`],
    ["an access token", `invalid token ${JWT}`],
    ["a webhook secret", `could not sign with whsec_${btoa(PASSWORD)}`],
    ["a Neon password", `password npg_${"A1b2".repeat(4)} was refused`],
    ["a Stripe key", `Invalid API Key provided: rk_${"test"}_${PASSWORD.replaceAll("-", "")}`],
    ["a named value", `{"client_secret":"${PASSWORD}"} and password=${PASSWORD}&x=1`],
  ])("lose %s before they are logged", (_what, message) => {
    const logged = capture();
    logFailure("a_tool", new Error(message));
    const kept = logged() + withoutSecrets(message) + errorText(new Error(message)) + JSON.stringify(describeError(new Error(message)));
    for (const secret of [PASSWORD, btoa(PASSWORD), JWT, "A1b2A1b2", PASSWORD.replaceAll("-", "")]) expect(kept).not.toContain(secret);
    expect(kept).toContain("[");
  });

  it("keep what helps to find the bug, and no row of a Postgres error", () => {
    expect(withoutSecrets("Neon is unreachable: timeout after 10000 ms")).toBe("Neon is unreachable: timeout after 10000 ms");
    const pg = Object.assign(new Error('invalid input syntax for type date: "Ayesha 0300 1234567"'), { code: "22007", table: "orders" });
    expect(describeError(pg)).toEqual({ kind: "postgres", code: "22007", table: "orders" });
    expect(errorText(pg)).toBe("Postgres error 22007");
  });
});

describe("the source code", () => {
  const files = Object.entries(env.TEST_SOURCES);

  it("holds no secret", () => {
    expect(files.length).toBeGreaterThan(50);
    for (const [path, text] of files) {
      expect(text, path).not.toMatch(/postgres(ql)?:\/\/[^\s:/]+:[^\s@]+@|npg_[A-Za-z0-9]{8}|sk-ant-|[sr]k_(live|test)_[A-Za-z0-9]|whsec_[A-Za-z0-9+/]{16}|-----BEGIN|eyJ[A-Za-z0-9_-]{20}/);
    }
  });

  it("never logs an error as it is: only through describeError or errorText", () => {
    for (const [path, text] of files) {
      for (const line of text.split("\n").filter((l) => /console\.(log|info|warn|error|debug)\(/.test(l))) {
        expect(line, path).not.toMatch(/\b(e|err|error|placement)(?: as \w+\))?\??\.message\b|\.stack\b|String\(err|[,{ ]err\s*[,})]|\benv\b|process\.env|secret|[tT]oken|Authorization/);
      }
    }
  });
});

describe("a running server", { timeout: 300_000 }, () => {
  it("puts no secret in a log, an error or any tool's result", async () => {
    const secrets = { BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET, CONFIRMATION_SECRET: env.CONFIRMATION_SECRET, STRIPE_SECRET_KEY: env.STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET: env.STRIPE_WEBHOOK_SECRET, databasePassword: env.HYPERDRIVE.password, accessToken: ana.token };
    for (const [name, value] of Object.entries(secrets)) expect(value.length, name).toBeGreaterThan(10);
    const logged = capture();
    const seen: string[] = [];

    const { tools } = (await everyTool(ana.token));
    // With no arguments: every tool answers something, a result, a question or an error.
    for (const t of tools) seen.push(JSON.stringify(await callTool(t.name, {}, ana.token)));
    seen.push(JSON.stringify(await rpc(1, "resources/read", { uri: "sales://schema" }, "sales://schema", ana.token)));
    seen.push(JSON.stringify(await rpc(1, "tasks/get", { taskId: "none" }, "none", ana.token)));

    // Refusals at the door, with their headers. The wrong token must not come back either.
    const forged = `${ana.token.slice(0, -4)}AAAA`;
    for (const token of [forged, `Basic ${PASSWORD}`, await accessTokenFor(ana.userId, "org_gone")]) {
      const res = await exports.default.fetch("http://localhost:8787/mcp", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: "{}",
      });
      expect(res.status).toBeGreaterThanOrEqual(400);
      const text = JSON.stringify([...res.headers]) + (await res.text());
      expect(text).not.toContain(token);
      seen.push(text);
    }

    expect(seen.length).toBeGreaterThan(30);
    for (const [name, value] of Object.entries(secrets)) {
      expect(seen.some((s) => s.includes(value)), `${name} in an answer`).toBe(false);
      expect(logged().includes(value), `${name} in the logs`).toBe(false);
    }
  });
});

describe("rotating BETTER_AUTH_SECRET (SECURITY.md, section 8)", () => {
  it("needs the old signing keys deleted; then new tokens work and old ones have no key", async () => {
    const rotated = createAuth({ db: env.AUTH_DB, baseURL: env.BETTER_AUTH_URL, secret: "a-new-secret-a-new-secret-a-new-secret-456" });
    const sign = () => rotated.api.signJWT({ body: { payload: { sub: ana.userId } } });
    const keyOf = (token: string) => JSON.parse(atob(token.split(".")[0].replaceAll("-", "+").replaceAll("_", "/"))).kid as string;
    vi.spyOn(console, "error").mockImplementation(() => {});

    // The private keys in D1 were encrypted with the old secret.
    await expect(sign()).rejects.toThrow();

    await env.AUTH_DB.prepare("DELETE FROM jwks").run();
    const { token } = await sign();
    const { keys } = await rotated.api.getJwks();
    const known = keys.map((k) => k.kid);
    expect(known).toContain(keyOf(token));
    expect(known).not.toContain(keyOf(ana.token));
  }, 60_000);
});
