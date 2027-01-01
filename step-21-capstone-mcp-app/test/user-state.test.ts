import { env } from "cloudflare:workers";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../src/state";

// UserState is one object per user PER COMPANY. Nothing but its name keeps
// two users apart, so these tests are about the name.

/** The confirmations an object remembers. */
const kept = (who: { orgId: string; userId: string }) =>
  runInDurableObject(userState(who), (_instance, ctx) => ctx.storage.sql.exec<{ id: string }>("SELECT id FROM used_confirmations").toArray().map((r) => r.id));

describe("UserState: one object per user per company", () => {
  it("the same user ID in two companies never shares an object", async () => {
    const inA = { orgId: "org_a", userId: "user_same" };
    const inB = { orgId: "org_b", userId: "user_same" };
    expect(userState(inA).id.equals(userState(inB).id)).toBe(false);

    expect(await userState(inA).useConfirmation("only-a", 300)).toBe(true);
    expect(await kept(inB)).toEqual([]);

    // And the other way round: what B uses doesn't change A's.
    expect(await userState(inB).useConfirmation("only-b", 300)).toBe(true);
    expect(await kept(inA)).toEqual(["only-a"]);
  });

  it("two users in one company never share an object", async () => {
    await userState({ orgId: "org_c", userId: "ana" }).useConfirmation("hers", 300);
    expect(await kept({ orgId: "org_c", userId: "ben" })).toEqual([]);
  });

  it("the same user in the same company always reaches the same object, even after it leaves memory", async () => {
    const ctx = { orgId: "org_d", userId: "ana" };
    expect(await userState(ctx).useConfirmation("once", 300)).toBe(true);
    await evictDurableObject(userState(ctx));
    expect(await userState(ctx).useConfirmation("once", 300)).toBe(false);
  });

  it("forgets a confirmation once it has expired anyway", async () => {
    const ctx = { orgId: "org_e", userId: "ana" };
    await userState(ctx).useConfirmation("old", -10);
    await userState(ctx).useConfirmation("new", 300);
    expect(await kept(ctx)).toEqual(["new"]);
  });

  it("refuses an ID shaped to look like another company's object", () => {
    // Without the check, both of these would be named "org:a:user:b:user:c".
    expect(() => userState({ orgId: "a:user:b", userId: "c" })).toThrow();
    expect(() => userState({ orgId: "a", userId: "b:user:c" })).toThrow();
    expect(() => userState({ orgId: "", userId: "c" })).toThrow();
  });

  it("only src/state/index.ts opens an object, so no tool can pick a name", () => {
    const offenders = Object.entries(env.TEST_SOURCES)
      .filter(([path]) => path !== "src/state/index.ts")
      .filter(([, text]) => /USER_STATE|COMPANY_USAGE|idFromName|idFromString|getByName/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
