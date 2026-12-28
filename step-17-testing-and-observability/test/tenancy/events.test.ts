import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { companyEvents } from "../../src/state";
import { callConfirmed, callTool, rpc } from "../rpc";
import { newSecret, webhookReceiver } from "../webhook-receiver";
import { companies, expectNoneOf, type Company } from "./companies";

// One company never receives another company's events, whichever way events
// are read: events/poll, list_recent_events or a webhook. A is on the shared
// database, B on its own, and each attacks the other.

const NAME = "order.created";
const poll = async (who: Company, cursor: string | null) => (await rpc(1, "events/poll", { name: NAME, cursor }, NAME, who.member.token)).result;
const recent = async (who: Company, args: object = {}) => (await callTool("list_recent_events", args, who.member.token)).result;

describe("events across companies", { timeout: 300_000 }, () => {
  let a: Company;
  let b: Company;
  let hook: ReturnType<typeof webhookReceiver>;
  beforeAll(async () => {
    ({ a, b } = await companies());
  }, 600_000);
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    hook = webhookReceiver();
    return () => vi.restoreAllMocks();
  });

  /** Orders with a total of their own, so an event can be recognised. */
  const order = async (who: Company, quantity: number) =>
    (await callConfirmed("create_order", { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity }] }, who.admin.token)).result.structuredContent;

  it("each company sees its own events and none of the other's, by all three ways", async () => {
    // The webhook URL is the same but for its path: only the company differs.
    const secrets = { a: newSecret(), b: newSecret() };
    for (const [who, path] of [[a, "a"], [b, "b"]] as const) {
      const delivery = { mode: "webhook", url: `https://hooks.example.com/${path}`, secret: secrets[path] };
      expect((await rpc(1, "events/subscribe", { name: NAME, delivery }, NAME, who.member.token)).error).toBeUndefined();
    }
    // A records three orders and B one, so A's cursors go further than B's.
    const mine = { a: [await order(a, 3), await order(a, 4), await order(a, 5)], b: [await order(b, 7)] };
    const totals = (events: { data: { total: number } }[]) => events.map((e) => e.data.total);

    for (const [me, them, own] of [[a, b, mine.a], [b, a, mine.b]] as const) {
      const expected = own.map((o) => o.total);
      const polled = await poll(me, "c0");
      const listed = await recent(me);
      expect(totals(polled.events)).toEqual(expected);
      expect(totals(listed.structuredContent.events)).toEqual(expected);
      // The same events with the same IDs, so a client can use both.
      expect(listed.structuredContent.events).toEqual(polled.events);
      expectNoneOf(them, polled, "events/poll");
      expectNoneOf(them, listed, "list_recent_events");

      // The other company's cursor only counts in the caller's own list.
      const theirs = (await recent(them)).structuredContent.cursor;
      for (const event of [...(await poll(me, theirs)).events, ...((await recent(me, { after: theirs })).structuredContent?.events ?? [])]) {
        expect(expected).toContain(event.data.total);
      }
    }

    await vi.waitFor(() => expect(hook.events()).toHaveLength(4), { timeout: 90_000, interval: 500 });
    const received = (path: string) => hook.events().filter((e) => e.url.endsWith(`/${path}`)).map((e) => e.body.data.total).sort((x, y) => x - y);
    expect(received("a")).toEqual(mine.a.map((o) => o.total));
    expect(received("b")).toEqual(mine.b.map((o) => o.total));
    // Two companies, two objects.
    expect(companyEvents(a.admin).id.equals(companyEvents(b.admin).id)).toBe(false);
  });

  it("no input can name another company", async () => {
    for (const extra of [{ org_id: b.admin.orgId }, { orgId: b.admin.orgId }]) {
      expect((await recent(a, extra)).isError).toBe(true);
      expect((await rpc(1, "events/poll", { name: NAME, arguments: extra, cursor: "c0" }, NAME, a.admin.token)).error.code).toBe(-32602);
      const kept = await rpc(1, "events/poll", { name: NAME, cursor: "c0", ...extra }, NAME, a.admin.token);
      expectNoneOf(b, kept, "events/poll", extra);
    }
  });
});
