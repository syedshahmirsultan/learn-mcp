import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { withDb } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { insertOrder } from "../src/sales/create-order";
import { signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool } from "./rpc";
import { envelopeOf, seedDemoInto } from "./sales";

// create_order, called over MCP as a signed-in user whose company has a copy
// of the demo data (119 orders, SO-1001 to SO-1119).

let seeded: Promise<TestUser> | undefined;
const user = () =>
  (seeded ??= signUpTestUser("Order taker").then(async (u) => {
    await seedDemoInto(u.orgId);
    return u;
  }));

const create = async (args: object) => (await callConfirmed("create_order", args, (await user()).token)).result;

/** The company's order and line counts, read as the owner. */
const counts = async (orgId: string) =>
  (
    await withOwnerDb((db) =>
      db.query<{ orders: number; lines: number }>(
        `SELECT (SELECT count(*) FROM orders WHERE org_id = $1)::int AS orders,
                (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS lines`,
        [orgId],
      ),
    )
  ).rows[0];

describe("create_order", () => {
  it("records the order and its lines, priced at today's list price", async () => {
    const { orgId } = await user();
    const before = await counts(orgId);
    const res = await create({
      customerEmail: "AYESHA@khanstationers.pk",
      orderDate: "2026-01-15",
      items: [
        { product: "green tea (100 bags)", quantity: 2 },
        { product: "A4 Copy Paper (500 sheets)", quantity: 3 },
      ],
    });
    expect(res.isError).toBeUndefined();
    const order = res.structuredContent;
    expect(order).toMatchObject({ order_date: "2026-01-15", customer: "Ayesha Khan" });
    expect(order.order_no).toMatch(/^SO-\d+$/);
    expect(Number(order.order_no.slice(3))).toBeGreaterThan(1119);
    expect(order.lines).toEqual(
      expect.arrayContaining([
        { product: "Green Tea (100 bags)", quantity: 2, unit_price: 730, line_total: 1460 },
        { product: "A4 Copy Paper (500 sheets)", quantity: 3, unit_price: 1450, line_total: 4350 },
      ]),
    );
    expect(order.total).toBe(5810);
    expect(await counts(orgId)).toEqual({ orders: before.orders + 1, lines: before.lines + 2 });

    // It's visible to list_orders straight away.
    const listed = (await callTool("list_orders", { from: "2026-01-15", to: "2026-01-15" }, (await user()).token)).result;
    expect(listed.structuredContent.orders.map((o: any) => o.order_no)).toContain(order.order_no);
  });

  it("freezes the price: a later list-price change doesn't change the saved line", async () => {
    const { orgId } = await user();
    const res = await create({ customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] });
    expect(res.isError).toBeUndefined();
    const paid = res.structuredContent.lines[0].unit_price;
    await withOwnerDb((db) => db.query("UPDATE products SET list_price = list_price + 100 WHERE org_id = $1 AND name = 'Stapler Heavy Duty'", [orgId]));
    const { rows } = await withOwnerDb((db) =>
      db.query(
        `SELECT i.unit_price::float8 AS unit_price FROM order_items i JOIN orders o USING (org_id, order_id)
          WHERE o.org_id = $1 AND o.order_no = $2`,
        [orgId, res.structuredContent.order_no],
      ),
    );
    expect(rows).toEqual([{ unit_price: paid }]);
  });

  it("gives each order the next number, even when two are created at once", async () => {
    const make = () => create({ customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] });
    const [a, b] = await Promise.all([make(), make()]);
    expect(a.isError).toBeUndefined();
    expect(b.isError).toBeUndefined();
    expect(a.structuredContent.order_no).not.toBe(b.structuredContent.order_no);
  });

  it("saves nothing if anything fails after the order row is written (one transaction)", async () => {
    const { orgId } = await user();
    const before = await counts(orgId);
    await expect(
      forTenant({ orgId, placement: { tier: "shared" } }, async (db) => {
        await insertOrder(db, envelopeOf(await user()), {
          customerEmail: "ayesha@khanstationers.pk",
          orderDate: "2026-01-16",
          items: [{ product: "Stapler Heavy Duty", quantity: 1 }],
        });
        throw new Error("simulated failure after the inserts");
      }),
    ).rejects.toThrow("simulated failure");
    expect(await counts(orgId)).toEqual(before);
  });

  it("returns clear, recoverable errors and saves nothing when the input is wrong", async () => {
    const { orgId } = await user();
    const before = await counts(orgId);
    const ok = { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] };
    for (const [args, message] of [
      [{ ...ok, customerEmail: "ayesha" }, "must be an email address"],
      [{ ...ok, customerEmail: "nobody@example.com" }, "No customer with the email nobody@example.com"],
      [{ ...ok, items: [] }, "at least 1 item"],
      [{ ...ok, items: [{ product: "Stapler Heavy Duty", quantity: 0 }] }, "quantity must be at least 1"],
      [{ ...ok, items: [{ product: "Stapler Heavy Duty", quantity: 1.5 }] }, "quantity must be a whole number"],
      [{ ...ok, items: [{ product: "Stapler Heavy Duty", quantity: "two" }] }, "quantity must be a whole number"],
      [{ ...ok, items: [{ product: "Flying Carpet", quantity: 1 }] }, 'No product named "Flying Carpet"'],
      [{ ...ok, items: [{ product: "Stapler Heavy Duty", quantity: 1 }, { product: "stapler heavy duty", quantity: 2 }] }, "appears more than once"],
      [{ ...ok, items: Array.from({ length: 21 }, () => ({ product: "Stapler Heavy Duty", quantity: 1 })) }, "at most 20 items"],
      [{ ...ok, orderDate: "09/12/2026" }, "YYYY-MM-DD"],
      [{ ...ok, orderDate: "2999-01-01" }, "in the future"],
      [{ ...ok, unit_price: 1 }, "unit_price"],
      [{ ...ok, items: [{ product: "Stapler Heavy Duty", quantity: 1, unit_price: 1 }] }, "unit_price"],
    ] as const) {
      const res = await create(args);
      expect(res.isError, JSON.stringify(args)).toBe(true);
      expect(res.content[0].text).toContain(message);
    }
    expect(await counts(orgId)).toEqual(before);
  });

  it("can't use another company's customer or product", async () => {
    // A second company with its own, differently named customer.
    const other = await signUpTestUser("Other company");
    await withOwnerDb((db) =>
      db.query("INSERT INTO customers (org_id, name, email, city) VALUES ($1, 'Secret Buyer', 'secret@other.pk', 'Quetta')", [
        other.orgId,
      ]),
    );
    const res = await create({ customerEmail: "secret@other.pk", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain("No customer with the email secret@other.pk");
  });

  it("runs as the connector role, which may insert orders but not edit them", async () => {
    await expect(withDb(env.HYPERDRIVE.connectionString, (db) => db.query("UPDATE orders SET order_date = order_date"))).rejects.toThrow(/permission denied/);
  });
});
