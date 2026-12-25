import { env } from "cloudflare:workers";
import { evictDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../src/state";
import type { Draft } from "../src/state/user-state";

// UserState is one object per user PER COMPANY. Nothing but its name keeps
// two users apart, so these tests are about the name.

const draft = (product: string): Draft => ({ customerEmail: "buyer@example.test", orderDate: null, items: [{ product, quantity: 2 }] });

describe("UserState: one object per user per company", () => {
  it("the same user ID in two companies never shares an object", async () => {
    const inA = { orgId: "org_a", userId: "user_same" };
    const inB = { orgId: "org_b", userId: "user_same" };
    expect(userState(inA).id.equals(userState(inB).id)).toBe(false);

    await userState(inA).addToDraft(draft("A's secret product"));
    expect(await userState(inB).getDraft()).toBeNull();

    // And the other way round: B's draft doesn't replace or change A's.
    await userState(inB).addToDraft(draft("B's product"));
    expect(await userState(inA).getDraft()).toEqual(draft("A's secret product"));
    expect(await userState(inB).getDraft()).toEqual(draft("B's product"));
  });

  it("two users in one company never share an object", async () => {
    await userState({ orgId: "org_c", userId: "ana" }).addToDraft(draft("Ana's"));
    expect(await userState({ orgId: "org_c", userId: "ben" }).getDraft()).toBeNull();
  });

  it("the same user in the same company always reaches the same object, even after it leaves memory", async () => {
    const ctx = { orgId: "org_d", userId: "ana" };
    await userState(ctx).addToDraft(draft("Kept"));
    await evictDurableObject(userState(ctx));
    expect(await userState(ctx).getDraft()).toEqual(draft("Kept"));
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
      .filter(([, text]) => /USER_STATE|idFromName|idFromString|getByName/.test(text.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });
});
