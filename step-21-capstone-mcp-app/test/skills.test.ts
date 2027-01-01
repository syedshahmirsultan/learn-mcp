import { beforeAll, describe, expect, it } from "vitest";
import { SKILLS } from "../src/skills";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool, everyTool, rpc } from "./rpc";
import { giveSample, idsOf, stockOf } from "./sample";
import { joinAsStaff, use } from "./use-tools";

// Skills over MCP (io.modelcontextprotocol/skills), over the 2026-07-28
// protocol, through the Worker's own fetch handler. And the routine itself:
// that its calls exist, and that they do what it says.

const SKILL = "skill://stockroom/weekly-reorder-review/SKILL.md";

async function sha256(text: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return `sha256:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

describe("the skills extension", () => {
  it("is declared, and lists the one skill, cached as private", async () => {
    expect((await rpc(1, "server/discover", {})).result.capabilities.extensions?.["io.modelcontextprotocol/skills"]).toBeDefined();
    const { result } = await rpc(2, "skills/list", {});
    expect(result).toMatchObject({ cacheScope: "private", ttlMs: 60_000 });
    expect(result.skills.map((s: { uri: string }) => s.uri)).toEqual([SKILL]);
    expect(result.skills[0].frontmatter).toMatchObject({ name: "weekly-reorder-review", metadata: { version: expect.stringMatching(/^\d+\.\d+\.\d+$/) } });
  });

  it("gets it by its address and serves its file, which matches its digest and size", async () => {
    const { skill } = (await rpc(3, "skills/get", { uri: SKILL })).result;
    expect(skill.resources).toHaveLength(1);
    const [content] = (await rpc(4, "resources/read", { uri: SKILL }, SKILL)).result.contents;
    expect(content.mimeType).toBe("text/markdown");
    expect(await sha256(content.text)).toBe(skill.resources[0].digest);
    expect(new TextEncoder().encode(content.text).byteLength).toBe(skill.resources[0].size);
  });

  it("refuses an unknown skill, and a file that isn't in one", async () => {
    expect((await rpc(5, "skills/get", { uri: "skill://stockroom/no-such-skill/SKILL.md" })).error.code).toBe(-32602);
    const uri = "skill://stockroom/weekly-reorder-review/secret.md";
    expect((await rpc(6, "resources/read", { uri }, uri)).error).toBeDefined();
  });

  it("is in resources/list as well, for an app without skills", async () => {
    expect((await rpc(7, "resources/list", {})).result.resources).toContainEqual(expect.objectContaining({ uri: SKILL, mimeType: "text/markdown" }));
  });
});

describe("the skill and the tools stay in step", () => {
  it("names only tools, arguments, parts and results that the server really has", async () => {
    const { tools } = await everyTool();
    const names = new Set(tools.map((t) => t.name as string));
    const known = new Set([...names, ...tools.flatMap((t) => JSON.stringify([t.inputSchema, t.outputSchema]).match(/[a-z]+(?:_[a-z]+)+/g) ?? [])]);
    for (const [skill, files] of Object.entries(SKILLS)) {
      const text = Object.values(files).join("\n");
      const words = [...text.matchAll(/`[^`\n]+`/g)].flatMap(([code]) => code.match(/[a-z]+(?:_[a-z]+)+/g) ?? []);
      expect(words.filter((w) => names.has(w)).length, `${skill} names no tools`).toBeGreaterThan(3);
      expect(words.filter((w) => !known.has(w)), skill).toEqual([]);
    }
  });

  it("holds no company's data, and nothing that looks like an ID or a key", () => {
    for (const text of Object.values(SKILLS).flatMap((files) => Object.values(files))) expect(text).not.toMatch(/\borg_|user_id|@|https?:|Gulshan|Anarkali/);
  });
});

describe("the routine, call by call, on the grocery sample", { timeout: 300_000 }, () => {
  let shop: TestUser;
  let helper: TestUser;
  let id: Record<string, number>;
  beforeAll(async () => {
    shop = await signUpTestUser("Shop owner (review)");
    helper = await joinAsStaff("Shop helper (review)", shop);
    await giveSample(shop, "grocery");
    ({ products: id } = await idsOf(shop.orgId));
  }, 300_000);

  it("staff can do all of it up to the phone call, and nothing is placed on the way", async () => {
    // 1. Count first: one call tells what is late and what to count.
    const start = await use(helper, "show_dashboard", { show: ["low_items", "not_counted", "late_orders", "count_list", "open_order_list"] });
    expect(start.open_order_list.orders[0]).toMatchObject({ order_number: "PO-1002", late: true });
    expect(start.count_list.products[0].name).toBe("Ironing spray");
    // Fewer pieces of dish soap than the records say: it is low now, and nobody would have known.
    const counts = start.count_list.products.map((p: any) => ({ product_id: p.product_id, counted: p.name === "Dish soap" ? 3 : p.on_hand }));
    await use(helper, "record_stock_counts", { counts });
    expect((await use(helper, "show_dashboard", { show: ["count_list"] })).count_list).toEqual({ products: [], total: 0 });

    // 2. One order for each supplier that has something low.
    const form = await use(helper, "open_reorder_form");
    expect(form).toMatchObject({ supplier: { name: "Noor Distributors" }, drafts: ["PO-1003"], without_supplier: 0 });
    expect(Object.fromEntries(form.lines.map((l: any) => [l.product_id, l.quantity]))).toEqual({ [id["Dish soap"]]: 13, [id["Hand soap"]]: 36, [id["Ironing spray"]]: 12 }); // 16 - 3, and as before
    expect(form.suppliers.filter((s: any) => s.low > 0)).toHaveLength(1);
    const { order } = await use(helper, "save_draft_order", { supplier_id: form.supplier.supplier_id, lines: form.lines });

    // 3. What the phone list needs is in the order itself.
    const saved = (await use(helper, "show_purchase_order", { order_number: order.order_number })).order;
    expect(saved).toMatchObject({ state: "draft", supplier_phone: "000-1000001", total: 13 * 265 + 36 * 95 + 12 * 410 });

    // 4. Staff can't place it, and it is still a draft.
    const before = await stockOf(shop.orgId);
    expect((await callTool("place_purchase_order", { order_number: order.order_number }, helper.token)).result.content[0].text).toMatch(/^403 Forbidden/);
    expect(await stockOf(shop.orgId)).toEqual(before);
  });
});
