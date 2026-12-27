import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { UNTRUSTED } from "../src/untrusted";
import { insertOrder, submitDraftOrder } from "../src/sales/create-order";
import { userState } from "../src/state";
import { MAX_LINE_QUANTITY, SUBMIT_TIMEOUT_MS } from "../src/state/user-state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, rpc } from "./rpc";
import { envelopeOf, seedDemoInto } from "./sales";

// The draft tools, called over MCP. Each call is its own stateless request,
// so anything that survives from one to the next came from UserState.

const AYESHA = "ayesha@khanstationers.pk";
const TEA = "Green Tea (100 bags)";
const PAPER = "A4 Copy Paper (500 sheets)";

let ana: TestUser;
beforeAll(async () => {
  ana = await signUpTestUser("Ana (drafts)");
  await seedDemoInto(ana.orgId);
}, 600_000);

const call = async (tool: string, args: object = {}, user = ana) => (await callConfirmed(tool, args, user.token)).result;
const textOf = (res: any) => res.content[0].text as string;

const orderCount = () =>
  withOwnerDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ana.orgId])).rows[0].n);

/** Starts each test with exactly this draft. */
async function freshDraft(args?: object) {
  await call("clear_draft");
  if (args) expect((await call("add_to_draft", args)).isError).toBeFalsy();
}

describe("building a draft", () => {
  it("keeps the draft between calls and adds quantities together", async () => {
    await freshDraft({ customerEmail: AYESHA });
    await call("add_to_draft", { items: [{ product: "green tea (100 BAGS)", quantity: 2 }] });
    await call("add_to_draft", { items: [{ product: TEA, quantity: 3 }, { product: PAPER, quantity: 1 }] });
    expect((await call("view_draft")).structuredContent).toEqual({
      untrusted_text: UNTRUSTED,
      has_draft: true,
      customerEmail: AYESHA,
      orderDate: null,
      items: [{ product: TEA, quantity: 5 }, { product: PAPER, quantity: 1 }],
      ready_to_submit: true,
    });
  });

  it("adds nothing when a product or customer isn't in the company's data", async () => {
    await freshDraft();
    for (const args of [{ customerEmail: "no.one@nowhere.test" }, { items: [{ product: TEA, quantity: 1 }, { product: "Unicorn", quantity: 1 }] }]) {
      expect((await call("add_to_draft", args)).isError).toBe(true);
    }
    expect((await call("view_draft")).structuredContent.has_draft).toBe(false);
  });

  it("never moves a draft to another customer, and keeps every line within create_order's limit", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: TEA, quantity: MAX_LINE_QUANTITY }] });
    const other = await withOwnerDb(
      async (db) => (await db.query<{ email: string }>("SELECT email FROM customers WHERE org_id = $1 AND email <> $2 LIMIT 1", [ana.orgId, AYESHA])).rows[0].email,
    );
    expect(textOf(await call("add_to_draft", { customerEmail: other }))).toContain(`already for ${AYESHA}`);
    expect((await call("add_to_draft", { items: [{ product: TEA, quantity: 1 }] })).isError).toBe(true);
    expect((await call("view_draft")).structuredContent).toMatchObject({ customerEmail: AYESHA, items: [{ product: TEA, quantity: MAX_LINE_QUANTITY }] });
  });

  it("clear_draft throws the draft away, and is safe to repeat", async () => {
    await freshDraft({ items: [{ product: TEA, quantity: 1 }] });
    expect((await call("clear_draft")).structuredContent.has_draft).toBe(false);
    expect((await call("clear_draft")).isError).toBeFalsy();
    expect((await call("view_draft")).structuredContent.has_draft).toBe(false);
  });

  it("a colleague in the same company sees their own draft, never Ana's", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: TEA, quantity: 4 }] });
    const { userId } = await signUpTestUser("Ben (drafts)");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), ana.orgId, userId, new Date().toISOString())
      .run();
    const ben = { userId, orgId: ana.orgId, token: await accessTokenFor(userId, ana.orgId) };
    expect((await call("view_draft", {}, ben)).structuredContent.has_draft).toBe(false);
    expect((await call("clear_draft", {}, ben)).isError).toBeFalsy();
    expect((await call("submit_draft", {}, ben)).isError).toBe(true);
    expect((await call("view_draft")).structuredContent.items).toEqual([{ product: TEA, quantity: 4 }]);
  });
});

describe("submit_draft", () => {
  it("records the order at today's list prices, then clears the draft", async () => {
    await freshDraft({ customerEmail: AYESHA, orderDate: "2026-01-20", items: [{ product: TEA, quantity: 2 }] });
    const before = await orderCount();
    const res = await call("submit_draft");
    expect(res.isError, JSON.stringify(res.content)).toBeFalsy();
    expect(res.structuredContent).toMatchObject({ order_date: "2026-01-20", customer: "Ayesha Khan" });
    expect(res.structuredContent.lines).toHaveLength(1);
    expect(await orderCount()).toBe(before + 1);
    expect((await call("view_draft")).structuredContent.has_draft).toBe(false);
    // Nothing left to submit a second time.
    expect((await call("submit_draft")).isError).toBe(true);
    expect(await orderCount()).toBe(before + 1);
  });

  it("refuses an unfinished draft and keeps it", async () => {
    const before = await orderCount();
    await freshDraft({ items: [{ product: TEA, quantity: 1 }] });
    expect(textOf(await call("submit_draft"))).toContain("no customer");
    await freshDraft({ customerEmail: AYESHA });
    expect(textOf(await call("submit_draft"))).toContain("no items");
    expect((await call("view_draft")).structuredContent.customerEmail).toBe(AYESHA);
    expect(await orderCount()).toBe(before);
  });

  it("keeps the draft when the order can't be saved, and submits it once the problem is gone", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: PAPER, quantity: 1 }] });
    const before = await orderCount();
    const rename = (from: string, to: string) =>
      withOwnerDb((db) => db.query("UPDATE products SET name = $3 WHERE org_id = $1 AND name = $2", [ana.orgId, from, to]));
    await rename(PAPER, "Renamed paper");
    try {
      const res = await call("submit_draft");
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain("the draft was kept");
    } finally {
      await rename("Renamed paper", PAPER);
    }
    expect(await orderCount()).toBe(before);
    expect((await call("view_draft")).structuredContent.items).toEqual([{ product: PAPER, quantity: 1 }]);
    expect((await call("submit_draft")).isError).toBeFalsy();
    expect(await orderCount()).toBe(before + 1);
  });

  it("two submits at the same moment record ONE order", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: TEA, quantity: 7 }] });
    const before = await orderCount();
    const results = await Promise.all([call("submit_draft"), call("submit_draft")]);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    expect(await orderCount()).toBe(before + 1);
  });

  it("a submit cut off AFTER the order was saved never records it twice (migration 0014)", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: TEA, quantity: 3 }, { product: PAPER, quantity: 2 }] });
    const before = await orderCount();
    const state = userState(ana);
    const begun = await state.beginSubmit();
    if (begun.status !== "ready") throw new Error(begun.status);
    const saved = await forTenant({ orgId: ana.orgId, placement: { tier: "shared" } }, (db) =>
      submitDraftOrder(db, envelopeOf(ana), begun.draftId, { customerEmail: AYESHA, orderDate: "2026-01-21", items: [...begun.draft.items] }),
    );
    // The Worker stops here: order saved, draft still there and locked.
    expect(await orderCount()).toBe(before + 1);
    expect((await call("submit_draft")).isError).toBe(true);
    await state.endSubmit(begun.token, "unknown");

    // Nothing can be added to a draft whose order may already be saved.
    expect(textOf(await call("add_to_draft", { items: [{ product: TEA, quantity: 1 }] }))).toContain("didn't finish");
    // Submitting again returns the SAME order, with its lines, and clears the draft.
    const again = await call("submit_draft");
    expect(again.isError, JSON.stringify(again.content)).toBeFalsy();
    expect(textOf(again)).toContain("already saved");
    expect(again.structuredContent).toMatchObject({ order_no: saved.order.order_no, total: saved.order.total, order_date: "2026-01-21" });
    expect(again.structuredContent.lines).toHaveLength(2);
    expect(await orderCount()).toBe(before + 1);
    expect((await call("view_draft")).structuredContent.has_draft).toBe(false);
  });

  it("a submit cut off BEFORE the order was saved goes through on the next try", async () => {
    await freshDraft({ customerEmail: AYESHA, items: [{ product: TEA, quantity: 1 }] });
    const before = await orderCount();
    const state = userState(ana);
    expect((await state.beginSubmit()).status).toBe("ready"); // the Worker stops here
    expect((await call("submit_draft")).isError).toBe(true); // still locked
    await runInDurableObject(state, (_instance, ctx) => {
      ctx.storage.sql.exec("UPDATE draft SET submit_started_at = ?", Date.now() - SUBMIT_TIMEOUT_MS - 1);
    });
    expect((await call("submit_draft")).isError).toBeFalsy();
    expect(await orderCount()).toBe(before + 1);
  });

  it("the database itself refuses a second order for one draft, but only within the company", async () => {
    const draftId = crypto.randomUUID();
    const order = { customerEmail: AYESHA, orderDate: "2026-01-22", items: [{ product: TEA, quantity: 1 }] };
    const insertAs = (user: TestUser) =>
      forTenant({ orgId: user.orgId, placement: { tier: "shared" } }, (db) => insertOrder(db, envelopeOf(user), order, draftId));
    await insertAs(ana);
    await expect(insertAs(ana)).rejects.toThrow(/orders_one_per_draft/);
    const other = await signUpTestUser("Other company (drafts)");
    await seedDemoInto(other.orgId);
    await expect(insertAs(other)).resolves.toMatchObject({ customer: "Ayesha Khan" });
  });

  it("a late answer from an old submit can't clear a newer draft", async () => {
    await freshDraft({ items: [{ product: TEA, quantity: 1 }] });
    await userState(ana).endSubmit("an-old-token", "saved");
    expect((await call("view_draft")).structuredContent.has_draft).toBe(true);
  });
});

describe("annotations", () => {
  it("tell the client which draft tools write, delete and can be repeated", async () => {
    const { tools } = (await rpc(1, "tools/list", {}, undefined, ana.token)).result;
    const hints = (name: string) => tools.find((t: { name: string }) => t.name === name).annotations;
    const closed = { openWorldHint: false };
    expect(hints("add_to_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, ...closed });
    expect(hints("view_draft")).toMatchObject({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, ...closed });
    expect(hints("clear_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, ...closed });
    expect(hints("submit_draft")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, ...closed });
  });
});
