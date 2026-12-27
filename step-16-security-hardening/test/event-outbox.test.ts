import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { eventsAfter } from "../src/events/outbox";
import { saveOrders } from "../src/imports/store";
import { insertOrder, lockOrders } from "../src/sales/create-order";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, request, rpc } from "./rpc";
import { envelopeOf, seedDemoInto } from "./sales";

// Which events are recorded, and when: in the same transaction as the order,
// or not at all. And reading them back with events/poll.

const AYESHA = "ayesha@khanstationers.pk";
const STAPLER = "Stapler Heavy Duty";
const SHARED = { tier: "shared" } as const;

const outbox = (who: TestUser) => forTenant({ orgId: who.orgId, placement: SHARED }, (db) => eventsAfter(db, who.orgId, 0, 100), { readOnly: true });
const inCompany = <T>(who: TestUser, fn: Parameters<typeof forTenant<T>>[1]) => forTenant({ orgId: who.orgId, placement: SHARED }, fn);
const orderOn = (orderDate: string, quantity = 1) => ({ customerEmail: AYESHA, orderDate, items: [{ product: STAPLER, quantity }] });
const poll = async (who: TestUser, params: object, name = "order.created") => rpc(1, "events/poll", { name, ...params }, name, who.token);

/** A company with the demo sales and, if given, a monthly target. */
async function company(monthlyTarget?: number): Promise<TestUser> {
  const user = await signUpTestUser("Events");
  await seedDemoInto(user.orgId);
  if (monthlyTarget !== undefined) await setTarget(user, monthlyTarget);
  return user;
}
async function setTarget(user: TestUser, monthlyTarget: number | null) {
  const res = await callConfirmed("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1, monthlyTarget }, user.token);
  expect(res.result.isError, JSON.stringify(res)).toBeFalsy();
  return res.result;
}

describe("the outbox", { timeout: 180_000 }, () => {
  let price: number;
  beforeAll(async () => {
    const { rows } = await withOwnerDb((db) => db.query("SELECT list_price::float8 AS p FROM products WHERE name = $1 LIMIT 1", [STAPLER]));
    price = rows[0].p;
  });

  it("create_order records order.created, with the envelope of the caller", async () => {
    const ana = await company();
    const { result } = await callConfirmed("create_order", { customerEmail: AYESHA, orderDate: "2026-01-15", items: [{ product: STAPLER, quantity: 2 }] }, ana.token);
    const events = await outbox(ana);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      seq: 1,
      name: "order.created",
      data: { order_no: result.structuredContent.order_no, order_date: "2026-01-15", total: 2 * price, line_count: 1 },
      tenant: { orgId: ana.orgId, userId: ana.userId },
    });
    // Refused before saving: no order, no event.
    await callConfirmed("create_order", { customerEmail: "nobody@nowhere.test", items: [{ product: STAPLER, quantity: 1 }] }, ana.token);
    expect(await outbox(ana)).toHaveLength(1);
  });

  it("submit_draft records it too, once", async () => {
    const ana = await company();
    await callTool("add_to_draft", { customerEmail: AYESHA, items: [{ product: STAPLER, quantity: 1 }] }, ana.token);
    const { result } = await callConfirmed("submit_draft", {}, ana.token);
    expect((await outbox(ana)).map((e) => e.data.order_no)).toEqual([result.structuredContent.order_no]);
  });

  it("an order that rolls back leaves no event of either kind", async () => {
    const ana = await company(1);
    await expect(
      inCompany(ana, async (db) => {
        await insertOrder(db, envelopeOf(ana), orderOn("2024-01-10"));
        expect(await eventsAfter(db, ana.orgId, 0, 10)).toHaveLength(2); // both were there, inside the transaction
        throw new Error("the connection broke before COMMIT");
      }),
    ).rejects.toThrow("broke before COMMIT");
    expect(await outbox(ana)).toEqual([]);
  });

  it("sales.threshold_reached: once, for the order that crosses, in the month the order is dated", async () => {
    const ana = await company(3 * price); // January 2024 has no demo sales
    const months = () => outbox(ana).then((all) => all.filter((e) => e.name === "sales.threshold_reached").map((e) => e.data));
    const add = (date: string, quantity: number) => inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn(date, quantity)));

    await add("2024-01-10", 2);
    await add("2024-02-01", 2); // another month: doesn't add up with January
    expect(await months()).toEqual([]);

    const crossing = await add("2024-01-31", 1); // exactly the target counts as reached
    const reached = { month: "2024-01", threshold: 3 * price, total: 3 * price, currency: "PKR", order_no: crossing.order_no };
    expect(await months()).toEqual([reached]);

    await add("2024-01-05", 5);
    expect(await months()).toEqual([reached]); // already past it

    // A higher target is a new line to cross. The old one never fires again.
    await setTarget(ana, 10 * price);
    await add("2024-01-05", 2);
    expect((await months()).map((d) => d.threshold)).toEqual([3 * price, 10 * price]);
    await setTarget(ana, null);
    await add("2024-03-05", 50);
    expect(await months()).toHaveLength(2);
  });

  it("two orders at the same moment: one crossing, and numbers without gaps", async () => {
    const ana = await company(4 * price);
    await Promise.all(Array.from({ length: 5 }, () => inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10")))));
    const events = await outbox(ana);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(events.filter((e) => e.name === "sales.threshold_reached")).toHaveLength(1);
    expect([...events].sort((a, b) => a.timestamp.localeCompare(b.timestamp)).map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("an import sends no order.created, but its orders count towards the target", async () => {
    const ana = await company(3 * price);
    await inCompany(ana, async (db) => {
      await lockOrders(db, ana.orgId);
      const { rows } = await db.query(
        `INSERT INTO imports (org_id, created_by, file_hash, total_rows) VALUES ($1, $2, repeat('a', 64), 4) RETURNING import_id,
           (SELECT customer_id FROM customers WHERE org_id = $1 AND email = $3) AS customer, (SELECT product_id FROM products WHERE org_id = $1 AND name = $4) AS product`,
        [ana.orgId, ana.userId, AYESHA, STAPLER],
      );
      const row = (n: number, orderDate: string) => ({
        row: { row: n, orderDate, customerEmail: AYESHA, product: STAPLER, quantity: 2, unitPrice: null },
        customerId: rows[0].customer,
        productId: rows[0].product,
      });
      await saveOrders(db, envelopeOf(ana), rows[0].import_id, [row(2, "2024-01-01"), row(3, "2024-01-02"), row(4, "2024-01-03"), row(5, "2024-02-01")]);
    });
    const events = await outbox(ana);
    // The second of January's three orders is the one that crosses.
    expect(events.map((e) => [e.name, e.data.month, e.data.total])).toEqual([["sales.threshold_reached", "2024-01", 4 * price]]);
  });

  it("the connector can't change or delete an event", async () => {
    const ana = await company();
    await inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10")));
    for (const sql of ["UPDATE event_outbox SET data = '{}'", "DELETE FROM event_outbox"]) {
      await expect(inCompany(ana, (db) => db.query(sql))).rejects.toThrow(/permission denied/);
    }
  });
});

describe("events/list and events/poll", { timeout: 180_000 }, () => {
  it("announces Events, and lists both", async () => {
    const ana = await signUpTestUser("Ana");
    const { result } = await rpc(1, "server/discover", {}, undefined, ana.token);
    expect(result.capabilities.extensions["io.modelcontextprotocol/events"]).toEqual({});
    expect(result.capabilities.events).toEqual({});
    const list = (await rpc(1, "events/list", {}, undefined, ana.token)).result;
    expect(list.resultType).toBe("complete");
    expect(list.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
  });

  it("starts from now, then returns each event once, filtered, in parts", async () => {
    const ana = await company();
    const add = (quantity: number) => inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10", quantity)));
    await add(1);
    const start = (await poll(ana, { cursor: null })).result;
    expect(start).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });

    const orders = [await add(1), await add(9), await add(2)];
    const all = (await poll(ana, { cursor: start.cursor })).result;
    expect(all.events.map((e: any) => e.data.order_no)).toEqual(orders.map((o) => o.order_no));
    expect(Object.keys(all.events[0]).sort()).toEqual(["data", "eventId", "name", "timestamp"]); // no envelope, no number
    expect((await poll(ana, { cursor: all.cursor })).result).toMatchObject({ events: [], cursor: all.cursor, hasMore: false });

    const first = (await poll(ana, { cursor: start.cursor, maxEvents: 1 })).result;
    expect(first).toMatchObject({ hasMore: true });
    const rest = (await poll(ana, { cursor: first.cursor })).result;
    expect([...first.events, ...rest.events]).toEqual(all.events);

    const large = (await poll(ana, { cursor: start.cursor, arguments: { min_total: orders[1].total } })).result;
    expect(large.events.map((e: any) => e.data.order_no)).toEqual([orders[1].order_no]);
    expect(large.cursor).toBe(all.cursor);
    expect((await poll(ana, { cursor: start.cursor }, "sales.threshold_reached")).result.events).toEqual([]);
  });

  it("says so when it skips events: too old, or a cursor that was never ours", async () => {
    const ana = await company();
    await inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10")));
    await withOwnerDb((db) => db.query("UPDATE event_outbox SET occurred_at = now() - interval '8 days' WHERE org_id = $1", [ana.orgId]));
    await inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10")));
    const old = (await poll(ana, { cursor: "c0" })).result;
    expect(old).toMatchObject({ truncated: true, cursor: "c2" });
    expect(old.events).toHaveLength(1);
    expect((await poll(ana, { cursor: "c999" })).result).toMatchObject({ truncated: true, cursor: "c2", events: [] });
  });

  it("another company's cursor shows nothing of that company", async () => {
    const [ana, bo] = await Promise.all([company(), company()]);
    await inCompany(ana, (db) => insertOrder(db, envelopeOf(ana), orderOn("2024-01-10")));
    expect((await poll(bo, { cursor: "c0" })).result.events).toEqual([]);
    expect((await poll(bo, { cursor: "c0", arguments: { org_id: ana.orgId } })).error.code).toBe(-32602);
  });

  it("refuses wrong requests with the codes of the specification", async () => {
    const ana = await signUpTestUser("Ana");
    expect((await poll(ana, {}, "order.deleted")).error).toMatchObject({ code: -32023, data: { kind: "event" } });
    expect((await poll(ana, { arguments: { min_totl: 5 } })).error.code).toBe(-32602);
    expect((await poll(ana, { cursor: "1; DROP" })).error.code).toBe(-32602);
    for (const header of [undefined, "sales.threshold_reached"]) {
      const res = await request(7, "events/poll", { name: "order.created" }, header, ana.token);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ id: 7, error: { code: -32020 } });
    }
  });
});
