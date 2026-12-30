import { describe, expect, it } from "vitest";
import { signUpTestUser } from "./auth";
import { UNTRUSTED } from "../src/untrusted";
import { callConfirmed, callTool } from "./rpc";
import { seedDemoInto } from "./sales";

// list_recent_events, the fallback for apps without the Events extension.
// test/tenancy/events.test.ts covers one company against another.

describe("list_recent_events", { timeout: 180_000 }, () => {
  it("lists the latest, then only what is new, and names the kind", async () => {
    const ana = await signUpTestUser("Recent");
    await seedDemoInto(ana.orgId);
    const list = async (args: object = {}) => (await callTool("list_recent_events", args, ana.token)).result;
    const order = async () =>
      (await callConfirmed("create_order", { customerEmail: "ayesha@khanstationers.pk", orderDate: "2024-01-10", items: [{ product: "Stapler Heavy Duty", quantity: 1 }] }, ana.token)).result.structuredContent.order_no as string;
    const numbers = (r: any) => r.structuredContent.events.map((e: any) => e.data.order_no);

    const empty = await list();
    expect(empty.structuredContent).toEqual({ untrusted_text: UNTRUSTED, events: [], cursor: "c0", has_more: false });
    expect(empty.content[0].text).toContain("No events yet");

    await callConfirmed("update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 1, monthlyTarget: 1 }, ana.token);
    const orders = [await order(), await order(), await order()];
    // The first order also reached the target.
    const all = await list();
    expect(all.structuredContent.events.map((e: any) => e.name)).toEqual(["order.created", "sales.threshold_reached", "order.created", "order.created"]);
    expect(all.structuredContent).toMatchObject({ cursor: "c4", has_more: false });
    expect(all.content[0].text).toContain(orders[2]);
    expect(JSON.stringify(all)).not.toContain(ana.orgId);

    // The latest two, still in the order they happened.
    expect(numbers(await list({ limit: 2 }))).toEqual(orders.slice(1));
    expect((await list({ limit: 2 })).structuredContent).toMatchObject({ cursor: "c4", has_more: false });
    // One kind only.
    expect((await list({ name: "sales.threshold_reached" })).structuredContent).toMatchObject({ events: [{ data: { month: "2024-01" } }], cursor: "c4", has_more: false });

    // Only what is new.
    expect((await list({ after: "c4" })).structuredContent.events).toEqual([]);
    const next = await order();
    expect(numbers(await list({ after: "c4" }))).toEqual([next]);

    // Reading on in steps misses nothing.
    const seen: string[] = [];
    let after = "c0";
    for (let more = true; more; ) {
      const { structuredContent: page } = await list({ after, limit: 2, name: "order.created" });
      seen.push(...page.events.map((e: any) => e.data.order_no));
      after = page.cursor;
      more = page.has_more;
    }
    expect(seen).toEqual([...orders, next]);
    expect(after).toBe("c5");
  });

  it("explains a wrong cursor, name or limit", async () => {
    for (const args of [{ after: "5" }, { name: "order.deleted" }, { limit: 0 }, { limit: 51 }]) {
      expect((await callTool("list_recent_events", args)).result.isError, JSON.stringify(args)).toBe(true);
    }
  });
});
