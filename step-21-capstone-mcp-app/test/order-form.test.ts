import { describe, expect, it } from "vitest";
import { callConfirmed, callTool } from "./rpc";
import { MARKER, twoCompanies } from "./two-companies";

// The OrderForm widget's two calls, as the host makes them for the signed-in
// user: open_order_form when the model shows the form, then create_order
// when the widget calls it back (app.callServerTool -> host -> tools/call).

describe("open_order_form", () => {
  it("lists only the caller's own customers and products, saves nothing, and fills in what the model passed", async () => {
    const { a } = await twoCompanies();
    const before = (await callTool("list_orders", {}, a.token)).result.structuredContent.matching.orders;

    const res = (
      await callTool("open_order_form", { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 2 }] }, a.token)
    ).result;
    expect(res.isError).toBeFalsy();
    const form = res.structuredContent;
    expect(form.customers.length).toBeGreaterThan(0);
    expect(form.products).toContainEqual(expect.objectContaining({ name: "Green Tea (100 bags)", list_price: expect.any(Number) }));
    expect(form.prefill).toEqual({ customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 2 }] });
    // Company B's own customer and product (named with MARKER) never appear.
    expect(JSON.stringify(res)).not.toContain(MARKER);
    // Small enough for any host (the skill's ~130 KB budget).
    expect(JSON.stringify(res).length).toBeLessThan(130_000);

    const after = (await callTool("list_orders", {}, a.token)).result.structuredContent.matching.orders;
    expect(after).toBe(before);
  });
});

describe("the form's submit: create_order called back through the host", () => {
  it("records the order in the caller's company only, with exactly the arguments the widget sends", async () => {
    const { a, b } = await twoCompanies();
    const count = async (token: string) =>
      (await callTool("list_orders", { customer: "ayesha@khanstationers.pk" }, token)).result.structuredContent.matching.orders as number;
    const [aBefore, bBefore] = [await count(a.token), await count(b.token)];

    // The same shape OrderForm.tsx builds from its fields.
    const fromWidget = { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 3 }] };
    const created = (await callConfirmed("create_order", fromWidget, a.token)).result;
    expect(created.isError).toBeFalsy();
    expect(created.structuredContent.lines).toEqual([expect.objectContaining({ product: "Green Tea (100 bags)", quantity: 3 })]);

    expect(await count(a.token)).toBe(aBefore + 1);
    expect(await count(b.token)).toBe(bBefore);
  });
});
