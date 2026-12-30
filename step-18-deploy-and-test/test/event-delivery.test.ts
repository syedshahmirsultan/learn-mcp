import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../src/db/tenant";
import { eventsAfter } from "../src/events/outbox";
import { publishAfter, type EventMessage } from "../src/events/queue";
import worker from "../src/index";
import { insertOrder } from "../src/sales/create-order";
import { companyEvents } from "../src/state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, rpc } from "./rpc";
import { envelopeOf, publisherFor, seedDemoInto } from "./sales";
import { newSecret, verifies, webhookReceiver } from "./webhook-receiver";

// From the outbox to the webhook: nothing lost, nothing sent to the wrong
// company, and a repeat that a receiver can recognise.

const QUEUE = "learn-mcp-step-18-events";
const HOOK = "https://hooks.example.com/";
const SHARED = { tier: "shared" } as const;

describe("event delivery", { timeout: 180_000 }, () => {
  let hook: ReturnType<typeof webhookReceiver>;
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    hook = webhookReceiver();
    return () => vi.restoreAllMocks();
  });

  async function company(database: "shared" | "enterprise" = "shared"): Promise<TestUser> {
    const user = await signUpTestUser("Events");
    if (database === "enterprise") {
      await withOwnerDb((db) =>
        db.query("INSERT INTO tenants (org_id, tier, db_binding, reason) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE_1', 'test')", [user.orgId]),
      );
    }
    await seedDemoInto(user.orgId, database);
    return user;
  }
  async function colleagueOf(admin: TestUser): Promise<TestUser> {
    const { userId } = await signUpTestUser("Colleague");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), admin.orgId, userId, new Date().toISOString())
      .run();
    return { userId, orgId: admin.orgId, token: await accessTokenFor(userId, admin.orgId) };
  }
  /** Saves an order and its event, but tells the queue nothing. */
  const order = (who: TestUser, quantity = 1) =>
    forTenant({ orgId: who.orgId, placement: SHARED }, (db) =>
      insertOrder(db, envelopeOf(who), { customerEmail: "ayesha@khanstationers.pk", orderDate: "2024-01-10", items: [{ product: "Stapler Heavy Duty", quantity }] }),
    );
  /** A subscription put straight into the company's object, so no background message mixes in. */
  async function subscribed(who: TestUser, path: string, over: object = {}) {
    const sub = { id: `sub_${path}`, userId: who.userId, name: "order.created", arguments: {}, url: HOOK + path, secret: newSecret(), expiresAt: Date.now() + 3_600_000, ...over };
    await companyEvents(who).save(sub, 0);
    return sub;
  }

  /** The Worker's own consumer, with a queue that only collects what is sent to it. */
  async function consume(bodies: unknown[], { attempts = 1, queue = QUEUE, workerEnv = env }: { attempts?: number; queue?: string; workerEnv?: Env } = {}) {
    const sent: EventMessage[] = [];
    const collecting = {
      send: async (m: EventMessage) => void sent.push(m),
      sendBatch: async (batch: Iterable<{ body: EventMessage }>) => void sent.push(...[...batch].map((m) => structuredClone(m.body))),
    } as unknown as Env["EVENT_DELIVERIES"];
    const batch = createMessageBatch(queue, bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts, body })));
    // getQueueResult doesn't report the delay a retry asked for, so note it here.
    const retried: [string, number | undefined][] = [];
    for (const m of batch.messages) {
      const retry = m.retry.bind(m);
      m.retry = (options) => {
        retried.push([m.id, options?.delaySeconds]);
        retry(options);
      };
    }
    await worker.queue(batch, { ...workerEnv, EVENT_DELIVERIES: collecting });
    const result = await getQueueResult(batch, createExecutionContext());
    return { sent, acked: result.explicitAcks, retried };
  }
  const publish = async (who: TestUser) => (await consume([{ kind: "publish", tenant: publisherFor(who) }])).sent;
  const waiting = (who: TestUser) =>
    runInDurableObject(companyEvents(who), (_i, ctx) => ctx.storage.sql.exec("SELECT subscription_id, event_id FROM deliveries").toArray());

  it("end to end: subscribe, create_order, and a signed webhook arrives", async () => {
    const ana = await company();
    const secret = newSecret();
    const { result: sub } = await rpc(1, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: `${HOOK}e2e`, secret } }, "order.created", ana.token);
    const { result } = await callConfirmed("create_order", { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] }, ana.token);
    await vi.waitFor(() => expect(hook.events()).toHaveLength(1), { timeout: 60_000, interval: 500 });
    const [event] = hook.events();
    expect(event.body).toEqual({
      eventId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      name: "order.created",
      timestamp: expect.any(String),
      data: { order_no: result.structuredContent.order_no, order_date: expect.any(String), total: result.structuredContent.total, line_count: 1 },
      cursor: "c0", // this event isn't acknowledged yet, so it isn't safe to skip it
    });
    expect(event.headers.get("X-MCP-Subscription-Id")).toBe(sub.id);
    expect(event.redirect).toBe("manual");
    expect(verifies(event, secret)).toBe(true);
    expect(event.text).not.toContain(ana.orgId);
    await vi.waitFor(async () => expect(await waiting(ana)).toEqual([]), { timeout: 10_000 });
  });

  it("a send that fails after the commit loses nothing: the alarm publishes it", async () => {
    const ana = await company();
    await subscribed(ana, "alarm");
    const broken = { send: async () => Promise.reject(new Error("the queue is down")) };
    const saved = await publishAfter(envelopeOf(ana), broken, () => order(ana));
    expect(saved.order_no).toMatch(/^SO-/); // the order succeeded all the same
    expect(hook.events()).toEqual([]);

    // A minute later. (The time is moved, not waited for.)
    await runInDurableObject(companyEvents(ana), (_i, ctx) => void ctx.storage.sql.exec("UPDATE sweep SET due_at = 0, armed_at = 0"));
    expect(await runDurableObjectAlarm(companyEvents(ana))).toBe(true);
    await vi.waitFor(() => expect(hook.events().map((e) => e.body.data.order_no)).toEqual([saved.order_no]), { timeout: 60_000, interval: 500 });
    expect(await runInDurableObject(companyEvents(ana), (_i, ctx) => ctx.storage.sql.exec("SELECT * FROM sweep").toArray())).toEqual([]);
  });

  it("an order that rolls back sends nothing, though the alarm still looks", async () => {
    const ana = await company();
    await subscribed(ana, "rollback");
    await expect(
      publishAfter(envelopeOf(ana), env.EVENT_DELIVERIES as never, () =>
        forTenant({ orgId: ana.orgId, placement: SHARED }, async (db) => {
          await insertOrder(db, envelopeOf(ana), { customerEmail: "ayesha@khanstationers.pk", orderDate: "2024-01-10", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] });
          throw new Error("rolled back");
        }),
      ),
    ).rejects.toThrow("rolled back");
    expect(await publish(ana)).toEqual([]);
  });

  it("goes to every matching subscription of the company, and to no other company", async () => {
    const [ana, bo] = await Promise.all([company(), company()]);
    const cy = await colleagueOf(ana);
    await subscribed(ana, "ana");
    await subscribed(cy, "cy");
    await subscribed(cy, "only-large", { arguments: { min_total: 10_000_000 } });
    await subscribed(cy, "target", { name: "sales.threshold_reached" });
    await subscribed(bo, "bo");
    await order(ana);

    const messages = await publish(ana);
    expect(messages).toHaveLength(2);
    // The envelope on each message is the event's own: the company, and who caused it.
    for (const m of messages) expect(m).toMatchObject({ kind: "deliver", tenant: envelopeOf(ana) });
    expect(await publish(bo)).toEqual([]);

    // A message with another company's envelope finds neither the subscription nor the event.
    const forged = messages.map((m) => ({ ...m, tenant: envelopeOf(bo) }));
    expect(await consume(forged)).toMatchObject({ acked: ["m0", "m1"], retried: [] });
    const boSub = { ...messages[0], tenant: envelopeOf(bo), subscriptionId: "sub_bo" };
    await runInDurableObject(companyEvents(bo), (_i, ctx) =>
      void ctx.storage.sql.exec("INSERT INTO deliveries (subscription_id, event_id, seq, webhook_id, tenant) VALUES ('sub_bo', ?, 1, 'msg_x', '{}')", (messages[0] as { eventId: string }).eventId),
    );
    await consume([boSub]);
    expect(hook.events()).toEqual([]);

    await consume(messages);
    expect(hook.events().map((e) => e.url).sort()).toEqual([`${HOOK}ana`, `${HOOK}cy`]);
    const [x, y] = hook.events();
    expect(x.body.eventId).toBe(y.body.eventId);
    expect(x.headers.get("webhook-id")).not.toBe(y.headers.get("webhook-id"));
  });

  it("repeated messages send one webhook", async () => {
    const ana = await company();
    await subscribed(ana, "repeat");
    await order(ana);
    const twice = await consume([{ kind: "publish", tenant: publisherFor(ana) }, { kind: "publish", tenant: publisherFor(ana) }]);
    const deliver = twice.sent[0];
    await consume([deliver, deliver]); // side by side: the second finds it busy or done
    await consume([deliver]);
    expect(await publish(ana)).toEqual([]);
    expect(hook.events()).toHaveLength(1);
  });

  it("a webhook that arrives twice is the same delivery, so the receiver ignores the copy", async () => {
    const ana = await company();
    await subscribed(ana, "lost-answer");
    await order(ana);
    const messages = await publish(ana);
    // The receiver handles the event, but its answer is lost the first time.
    const handled = new Map<string, unknown>();
    let copies = 0;
    hook.respond = (r) => {
      const id = r.headers.get("webhook-id")!;
      if (handled.has(id)) copies++;
      else handled.set(id, r.body);
      return new Response(null, { status: hook.events().length === 1 ? 504 : 204 });
    };
    await consume(messages);
    await consume(messages, { attempts: 2 });
    expect(hook.events()).toHaveLength(2);
    const [first, copy] = hook.events();
    expect(copy.body.eventId).toBe(first.body.eventId);
    expect(handled.size).toBe(1);
    expect(copies).toBe(1);
  });

  it("a publish that breaks before its messages are sent is finished by the next one", async () => {
    const ana = await company();
    await subscribed(ana, "broken");
    await order(ana);
    const company_ = companyEvents(ana);
    const events = await forTenant({ orgId: ana.orgId, placement: SHARED }, (db) => eventsAfter(db, ana.orgId, 0, 10));
    await company_.plan(events); // ...and the Worker stops here
    expect(await publish(ana)).toHaveLength(1);
  });

  it("retries with longer waits and the same webhook-id, then gives up; a slow or broken endpoint holds up nobody", async () => {
    const ana = await company();
    const bad = await subscribed(ana, "bad");
    await subscribed(ana, "good");
    await order(ana);
    const messages = await publish(ana);
    hook.respond = (r) => new Response(null, { status: r.url.endsWith("bad") ? 503 : 200 });
    const first = await consume(messages);
    expect(first.acked).toHaveLength(1);
    expect(first.retried.map(([, delay]) => delay)).toEqual([30]);
    const toBad = messages.filter((m) => m.kind === "deliver" && m.subscriptionId === bad.id);
    for (const [attempts, delay] of [[2, 60], [3, 120], [4, 240]]) {
      expect((await consume(toBad, { attempts })).retried).toEqual([["m0", delay]]);
    }
    expect(await consume(toBad, { attempts: 5 })).toMatchObject({ acked: ["m0"], retried: [] });
    const tries = hook.events().filter((e) => e.url.endsWith("bad"));
    expect(tries).toHaveLength(5);
    expect(new Set(tries.map((t) => t.headers.get("webhook-id"))).size).toBe(1);
    expect(await waiting(ana)).toEqual([]);

    // The client can see it on its next refresh, and where to read on from.
    const saved = await companyEvents(ana).save(bad, 0);
    expect(saved).toMatchObject({ isNew: false, position: 1, deliveryStatus: { lastError: "http_5xx", failedSince: expect.any(String) } });
  });

  it.each([410, 413])("doesn't retry after a %i", async (status) => {
    const ana = await company();
    await subscribed(ana, "no");
    await order(ana);
    hook.respond = () => new Response(null, { status });
    expect(await consume(await publish(ana))).toMatchObject({ acked: ["m0"], retried: [] });
    expect(await waiting(ana)).toEqual([]);
  });

  it("checks the address again at every delivery, and follows no redirect", async () => {
    const ana = await company();
    await subscribed(ana, "rebind");
    await order(ana);
    const messages = await publish(ana);
    hook.addresses = ["10.0.0.5"]; // the name moved after subscribing
    expect((await consume(messages)).retried).toEqual([["m0", 30]]);
    expect(hook.received).toEqual([]);
    hook.addresses = ["93.184.215.14"];
    hook.respond = () => new Response(null, { status: 307, headers: { Location: "https://10.0.0.5/" } });
    expect((await consume(messages, { attempts: 2 })).retried).toEqual([["m0", 60]]);
    expect(hook.received).toHaveLength(1);
  });

  it("someone who left the company gets nothing more, only a notice", async () => {
    const ana = await company();
    const cy = await colleagueOf(ana);
    const subs = [await subscribed(cy, "left-1"), await subscribed(cy, "left-2", { name: "sales.threshold_reached" })];
    await subscribed(ana, "stays");
    await order(ana);
    const messages = await publish(ana);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(cy.userId, ana.orgId).run();
    await consume(messages);
    expect(hook.events().map((e) => e.url)).toEqual([`${HOOK}stays`]);
    const notices = hook.received.filter((r) => r.body.type === "terminated");
    expect(notices.map((n) => n.url).sort()).toEqual(subs.map((s) => s.url));
    expect(notices[0].body.error.code).toBe(-32024);
    // Joining again doesn't bring the old subscriptions back.
    expect(await runInDurableObject(companyEvents(ana), (_i, ctx) => ctx.storage.sql.exec("SELECT id FROM subscriptions").toArray())).toEqual([{ id: "sub_stays" }]);
  });

  it("signs with the old secret too, just after it was replaced", async () => {
    const ana = await company();
    const sub = await subscribed(ana, "rotate");
    const secret = newSecret();
    await companyEvents(ana).save({ ...sub, secret }, 0);
    await order(ana);
    await consume(await publish(ana));
    expect([verifies(hook.events()[0], sub.secret), verifies(hook.events()[0], secret), verifies(hook.events()[0], newSecret())]).toEqual([true, true, false]);
  });

  it("a database outage is retried, and dead letters lose no event", async () => {
    const ana = await company();
    const sub = await subscribed(ana, "outage");
    await order(ana);
    const [message] = await publish(ana);
    const noD1 = { ...env, AUTH_DB: { prepare: () => { throw new Error("D1 is unavailable"); } } as unknown as D1Database };
    expect((await consume([message], { workerEnv: noD1 })).retried).toEqual([["m0", 30]]);
    expect(hook.events()).toEqual([]);

    // Every try used up: that delivery is given up on, a publish starts again.
    expect(await consume([message, { kind: "publish", tenant: publisherFor(ana) }], { queue: `${QUEUE}-dlq` })).toMatchObject({ acked: ["m0", "m1"] });
    expect(await waiting(ana)).toEqual([]);
    expect(await runInDurableObject(companyEvents(ana), (_i, ctx) => ctx.storage.sql.exec("SELECT id FROM sweep").toArray())).toHaveLength(1);
    expect(await companyEvents(ana).nextAfter()).toBe(1);
    expect(sub.id).toBe("sub_outage");
  });

  it("works for a company on its own database", async () => {
    const big = await company("enterprise");
    await subscribed(big, "enterprise");
    const { result } = await callConfirmed("create_order", { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] }, big.token);
    await vi.waitFor(() => expect(hook.events().map((e) => e.body.data.order_no)).toEqual([result.structuredContent.order_no]), { timeout: 60_000, interval: 500 });
  });

  it("publishes as the service, never in a person's name", async () => {
    const ana = await company();
    await subscribed(ana, "service");
    await order(ana);
    // The person who placed the order has left. The company still gets its event.
    const cy = await colleagueOf(ana);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(cy.userId, ana.orgId).run();
    const sent: unknown[] = [];
    await publishAfter(envelopeOf(cy), { send: async (m: EventMessage) => void sent.push(m) } as never, async () => null);
    expect(sent).toEqual([{ kind: "publish", tenant: publisherFor(ana) }]);
    expect(JSON.stringify(sent)).not.toContain(cy.userId);
    expect((await consume(sent)).sent).toHaveLength(1);
    // And a message that puts a person in the service's place, or both, is dropped.
    for (const tenant of [envelopeOf(ana), { ...publisherFor(ana), userId: ana.userId }, { ...publisherFor(ana), service: "import-closer" }]) {
      expect(await consume([{ kind: "publish", tenant }])).toMatchObject({ acked: ["m0"], sent: [] });
    }
  });

  it("a subscriber who is demoted keeps their events: any member may have them", async () => {
    const ana = await company();
    const cy = await colleagueOf(ana);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ?1 AND organizationId = ?2").bind(cy.userId, ana.orgId).run();
    await subscribed(cy, "demoted");
    await order(ana);
    const messages = await publish(ana);
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(cy.userId, ana.orgId).run();
    await consume(messages);
    expect(hook.events().map((e) => e.url)).toEqual([`${HOOK}demoted`]);
  });

  it("drops a message that isn't the expected shape", async () => {
    expect(await consume([{ hello: "world" }, { kind: "deliver", tenant: { orgId: "a" } }])).toMatchObject({ acked: ["m0", "m1"], sent: [] });
  });
});
