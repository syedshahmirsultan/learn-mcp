import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callbackUrlProblem, isPublicAddress } from "../src/events/callback-url";
import { isWebhookSecret, sendWebhook } from "../src/events/webhook";
import { companyEvents, userState } from "../src/state";
import { MAX_SUBSCRIPTIONS } from "../src/state/company-events";
import { WRITE_LIMIT } from "../src/state/user-state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { rpc } from "./rpc";
import { newSecret, verifies, webhookReceiver } from "./webhook-receiver";

// Subscribing a webhook, and which URLs this server will send to.

describe("which URLs are allowed", () => {
  it.each([
    "http://hooks.example.com/x",
    "ftp://hooks.example.com/x",
    "not a url",
    "https://user:pw@hooks.example.com/x",
    "https://localhost/x",
    "https://LOCALHOST./x",
    "https://app.localhost/x",
    "https://printer.local/x",
    "https://metadata.google.internal/x",
    "https://intranet/x",
    "https://127.0.0.1/x",
    "https://0x7f.1/x",
    "https://2130706433/x",
    "https://10.0.0.5/x",
    "https://[::1]/x",
    "https://[::ffff:10.0.0.1]/x",
    "https://8.8.8.8/x",
  ])("refuses %s", (url) => expect(callbackUrlProblem(url)).not.toBeNull());

  it.each(["https://hooks.example.com/x?y=1", "https://chatgpt.com/hook", "https://hooks.example.com:8443/x"])("allows %s", (url) =>
    expect(callbackUrlProblem(url)).toBeNull(),
  );

  it.each([
    "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:8.8.8.8", "64:ff9b::a00:1", "fc00::1", "fd12::1", "fe80::1", "ff02::1", "2001:db8::1", "2002:a00:1::1", "2001::1", "nonsense",
  ])("%s is not public", (address) => expect(isPublicAddress(address)).toBe(false));

  it.each(["8.8.8.8", "172.15.0.1", "172.32.0.1", "100.128.0.1", "2606:4700::1", "2a00:1450::1"])("%s is public", (address) =>
    expect(isPublicAddress(address)).toBe(true),
  );

  it("accepts only secrets of 24 to 64 bytes", () => {
    const of = (bytes: number) => `whsec_${Buffer.alloc(bytes, 7).toString("base64")}`;
    expect([23, 24, 64, 65].map((n) => isWebhookSecret(of(n)))).toEqual([false, true, true, false]);
    expect(isWebhookSecret(of(32).slice(6))).toBe(false);
    expect(isWebhookSecret("whsec_not base64!")).toBe(false);
  });
});

describe("events/subscribe", { timeout: 120_000 }, () => {
  let hook: ReturnType<typeof webhookReceiver>;
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    hook = webhookReceiver();
    return () => vi.restoreAllMocks();
  });

  const URL_A = "https://hooks.example.com/a";
  const params = (over: object = {}, delivery: object = {}) => ({
    name: "order.created",
    arguments: {},
    delivery: { mode: "webhook", url: URL_A, secret: newSecret(), ...delivery },
    cursor: null,
    ...over,
  });
  const subscribe = (who: TestUser, p: { name: string }) => rpc(1, "events/subscribe", p, p.name, who.token);
  const unsubscribe = (who: TestUser, p: { name: string }) => rpc(1, "events/unsubscribe", p, p.name, who.token);
  const rows = (who: TestUser) => runInDurableObject(companyEvents(who), (_i, ctx) => ctx.storage.sql.exec("SELECT * FROM subscriptions ORDER BY id").toArray());

  it("challenges the endpoint, signed, then grants at most a day", async () => {
    const ana = await signUpTestUser("Ana");
    const p = params();
    const { result } = await subscribe(ana, p);
    expect(result).toMatchObject({ resultType: "complete", id: expect.stringMatching(/^sub_[0-9a-f]{32}$/), cursor: "c0", truncated: false });
    const hours = (Date.parse(result.refreshBefore) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
    expect(hook.received).toHaveLength(1);
    const [challenge] = hook.received;
    expect(challenge.body).toEqual({ type: "verification", challenge: expect.any(String) });
    expect(challenge.headers.get("webhook-id")).toMatch(/^msg_verification_[A-Za-z0-9_-]+$/);
    expect(challenge.headers.get("X-MCP-Subscription-Id")).toBe(result.id);
    expect(challenge.redirect).toBe("manual");
    expect(verifies(challenge, p.delivery.secret)).toBe(true);
    expect(JSON.stringify(result)).not.toContain(p.delivery.secret);
    // The audit log says who opened this way out, but not where it leads.
    await vi.waitFor(async () => {
      const { rows: log } = await withOwnerDb((db) => db.query("SELECT * FROM audit_log WHERE org_id = $1 AND action = 'events/subscribe' ORDER BY id", [ana.orgId]));
      expect(log.map((r) => [r.actor, r.result])).toEqual([[ana.userId, "started"], [ana.userId, "ok"]]);
      expect(JSON.stringify(log)).not.toContain("hooks.example.com");
    }, { timeout: 20_000, interval: 1_000 });
  });

  it("again with the same request refreshes the one subscription, without a new challenge", async () => {
    const ana = await signUpTestUser("Ana");
    const p = params({ arguments: { min_total: 100 } });
    const first = (await subscribe(ana, p)).result;
    const again = (await subscribe(ana, { ...p, ttlMs: 1000 } as typeof p)).result;
    expect(again.id).toBe(first.id);
    expect(again.deliveryStatus).toEqual({ active: true, lastDeliveryAt: null, lastError: null });
    const minutes = (Date.parse(again.refreshBefore) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(4); // never shorter than 5 minutes
    expect(minutes).toBeLessThanOrEqual(5);
    expect(await rows(ana)).toHaveLength(1);
    expect(hook.received).toHaveLength(1);
    // Another filter is another subscription.
    expect((await subscribe(ana, params({ arguments: { min_total: 200 } }))).result.id).not.toBe(first.id);
    expect(await rows(ana)).toHaveLength(2);
  });

  it("the same request from a colleague, or in another company, is a subscription of its own", async () => {
    const [ana, bo] = await Promise.all([signUpTestUser("Ana"), signUpTestUser("Bo")]);
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, bo.userId, new Date().toISOString())
      .run();
    const boInAna = { userId: bo.userId, orgId: ana.orgId, token: await accessTokenFor(bo.userId, ana.orgId) };
    const p = params();
    const ids = [];
    for (const who of [ana, boInAna, bo]) ids.push((await subscribe(who, p)).result.id);
    expect(new Set(ids).size).toBe(3);
    expect(hook.received).toHaveLength(3); // each user is challenged for themselves
    // Unsubscribing ends only the caller's.
    await unsubscribe(boInAna, p);
    expect((await rows(ana)).map((r) => r.user_id)).toEqual([ana.userId]);
    expect(await rows(bo)).toHaveLength(1);
    expect((await unsubscribe(boInAna, p)).result.resultType).toBe("complete"); // twice is fine
  });

  it("saves nothing when the endpoint doesn't answer the challenge", async () => {
    const ana = await signUpTestUser("Ana");
    for (const [answer, reason] of [
      [() => Response.json({ challenge: "guess" }), "challenge_failed"],
      [() => new Response("ok"), "challenge_failed"],
      [() => new Response("x".repeat(10_000)), "challenge_failed"],
      [() => new Response(null, { status: 302, headers: { Location: "https://10.0.0.1/" } }), "http_4xx"],
      [() => new Response("secret detail", { status: 500 }), "http_5xx"],
    ] as const) {
      hook.respondToChallenge = answer;
      const { error } = await subscribe(ana, params());
      expect(error).toMatchObject({ code: -32027, data: { reason } });
      expect(JSON.stringify(error)).not.toContain("secret detail");
    }
    expect(await rows(ana)).toEqual([]);
  });

  it("sends nothing to a name that resolves to a private address, even only partly", async () => {
    const ana = await signUpTestUser("Ana");
    for (const addresses of [["10.0.0.5"], ["93.184.215.14", "127.0.0.1"], ["93.184.215.14", "::1"], []]) {
      hook.addresses = addresses;
      expect((await subscribe(ana, params())).error).toMatchObject({ code: -32027, data: { reason: "connection_refused" } });
    }
    expect(hook.received).toEqual([]);
  });

  it("refuses wrong requests before sending anything", async () => {
    const ana = await signUpTestUser("Ana");
    for (const [p, code] of [
      [params({}, { mode: "push" }), -32026],
      [params({}, { url: "http://hooks.example.com/a" }), -32602],
      [params({}, { url: "https://169.254.169.254/latest" }), -32602],
      [params({}, { secret: "whsec_c2hvcnQ=" }), -32602],
      [params({}, { secret: undefined }), -32602],
      [params({ name: "order.deleted" }), -32023],
      [params({ arguments: { user_id: "someone" } }), -32602],
    ] as const) {
      expect((await subscribe(ana, p)).error?.code, JSON.stringify(p)).toBe(code);
    }
    expect(hook.received).toEqual([]);
  });

  it("limits subscriptions per user, and calls per minute", async () => {
    const ana = await signUpTestUser("Ana");
    const expiresAt = Date.now() + 600_000;
    for (let i = 0; i < MAX_SUBSCRIPTIONS; i++) {
      await companyEvents(ana).save({ id: `sub_${i}`, userId: ana.userId, name: "order.created", arguments: {}, url: URL_A, secret: newSecret(), expiresAt }, 0);
    }
    expect((await subscribe(ana, params())).error).toMatchObject({ code: -32025, data: { limit: "subscriptions", max: MAX_SUBSCRIPTIONS } });
    // The calls of the last minute, put there directly: 20 real ones can take longer than the minute.
    await runInDurableObject(userState(ana), (_i, ctx) => {
      for (let i = 0; i < WRITE_LIMIT; i++) ctx.storage.sql.exec("INSERT INTO write_calls (called_at) VALUES (?)", Date.now());
    });
    expect((await subscribe(ana, params())).error).toMatchObject({ code: -32025, data: { limit: "calls" } });
  });

  it("an expired subscription is gone, with its secret", async () => {
    const ana = await signUpTestUser("Ana");
    await subscribe(ana, params());
    await runInDurableObject(companyEvents(ana), (_i, ctx) => void ctx.storage.sql.exec("UPDATE subscriptions SET expires_at = ?", Date.now() - 1));
    expect(await companyEvents(ana).nextAfter()).toBeNull();
    await subscribe(ana, params());
    await runInDurableObject(companyEvents(ana), (_i, ctx) => void ctx.storage.sql.exec("UPDATE subscriptions SET expires_at = ?", Date.now() - 1));
    expect(await runDurableObjectAlarm(companyEvents(ana))).toBe(true);
    expect(await rows(ana)).toEqual([]);
  });

  it("a slow endpoint is cut off after 5 seconds", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      (_url, init) => new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason))),
    );
    const started = Date.now();
    expect(await sendWebhook({ url: URL_A, secrets: [newSecret()], subscriptionId: "sub_1" }, "msg_1", {})).toEqual({ ok: false, error: "timeout" });
    expect(Date.now() - started).toBeLessThan(8_000);
  });
});
