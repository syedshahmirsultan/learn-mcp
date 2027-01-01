import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindingOf, CONFIRM_SECONDS } from "../src/confirm/seal";
import { userState } from "../src/state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callTool, everyTool, rpc } from "./rpc";
import { giveSample, stockOf } from "./sample";

// Ask before harm (src/confirm): every destructive or irreversible tool asks
// first, and a confirmation is good for one company, user, tool and set of
// arguments, once, for five minutes.

const FORMS = { elicitation: { form: {} } };
type Reply = { action: "accept" | "decline" | "cancel"; content?: object };
const typed = (word: string): Reply => ({ action: "accept", content: { typed: word } });

/** One call from a client that can show forms; on a retry, with the user's reply and the state. */
const formCall = async (who: TestUser, tool: string, args: object, reply?: Reply, requestState?: string) =>
  rpc(
    1,
    "tools/call",
    { name: tool, arguments: args, ...(reply && { inputResponses: { confirm: reply } }), ...(requestState !== undefined && { requestState }) },
    tool,
    who.token,
    FORMS,
  );
const textOf = (res: any): string => res.result.content[0].text;

/** Asks, checks that it is a form, and returns the message and the state. */
async function asked(who: TestUser, tool: string, args: object): Promise<{ message: string; schema: any; state: string }> {
  const { result } = await formCall(who, tool, args);
  expect(result.resultType, JSON.stringify(result)).toBe("input_required");
  const { method, params } = result.inputRequests.confirm;
  expect(method).toBe("elicitation/create");
  expect(params.mode).toBe("form");
  return { message: params.message, schema: params.requestedSchema, state: result.requestState };
}

const SETTINGS = { currency: "PKR", timeZone: "Asia/Karachi" };
const CHANGE = { currency: "USD" };
const currencyOf = async (who: TestUser) =>
  withOwnerDb(async (db) => (await db.query("SELECT currency FROM company_settings WHERE org_id = $1", [who.orgId])).rows[0].currency as string);

async function join(user: TestUser, manager: TestUser, role: "manager" | "staff"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), manager.orgId, user.userId, role, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: manager.orgId, token: await accessTokenFor(user.userId, manager.orgId) };
}

let ana: TestUser; // manager of company A
let bo: TestUser; // manager of company B
let cy: TestUser; // another manager of company A
let anaInB: TestUser; // Ana again, signed in to company B, where she is a manager too

beforeAll(async () => {
  [ana, bo] = await Promise.all([signUpTestUser("Ana (confirm)"), signUpTestUser("Bo (confirm)")]);
  cy = await join(await signUpTestUser("Cy (confirm)"), ana, "manager");
  anaInB = await join(ana, bo, "manager");
}, 600_000);

const everyone = () => [ana, bo, cy, anaInB];
beforeEach(async () => {
  for (const who of everyone()) {
    // These tests are about confirmations, not about the write limit.
    await runInDurableObject(userState(who), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));
  }
  // The same settings in both companies, so that both would be shown the same message.
  await withOwnerDb(async (db) => {
    for (const { orgId, userId } of [ana, bo]) {
      await db.query(
        `INSERT INTO company_settings (org_id, currency, time_zone, updated_by) VALUES ($1, 'PKR', 'Asia/Karachi', $2)
         ON CONFLICT (org_id) DO UPDATE SET currency = 'PKR', time_zone = 'Asia/Karachi'`,
        [orgId, userId],
      );
    }
  });
});
afterEach(() => vi.restoreAllMocks());

describe("what our bind function puts in", () => {
  const caller = { orgId: "org_1", userId: "user_1" };
  it("is the way of asking, the company, the user, the tool and the arguments", () => {
    expect(bindingOf({ via: "form", caller, tool: "remove_member", args: { email: "x@y.pk" } })).toBe(
      '["form","org_1","user_1","remove_member",{"email":"x@y.pk"}]',
    );
  });
  it("doesn't change when a client sends the same arguments in another order", () => {
    const of = (args: object) => bindingOf({ via: "form", caller, tool: "t", args });
    expect(of({ a: 1, b: [{ c: 2, d: 3 }] })).toBe(of({ b: [{ d: 3, c: 2 }], a: 1 }));
    expect(of({ a: [1, 2] })).not.toBe(of({ a: [2, 1] }));
  });
});

describe("a client with forms", () => {
  it("asks first, says exactly what will happen, and does it once the word is typed", async () => {
    const { message, schema, state } = await asked(ana, "update_company_settings", CHANGE);
    expect(message).toContain("Currency: PKR becomes USD");
    // One text field, for the word. Never a password, a token or a payment detail.
    expect(schema).toEqual({ type: "object", properties: { typed: { type: "string", title: "Type change to confirm", maxLength: 300 } }, required: ["typed"] });
    expect(await currencyOf(ana)).toBe("PKR");

    const done = await formCall(ana, "update_company_settings", CHANGE, typed(" Change "), state);
    expect(done.result.isError, JSON.stringify(done)).toBeFalsy();
    expect(done.result.structuredContent.settings.currency).toBe("USD");
    expect(await currencyOf(ana)).toBe("USD");
  });

  it("the state holds nothing private: a random ID and a hash", async () => {
    const { state } = await asked(ana, "update_company_settings", CHANGE);
    const body = JSON.parse(atob(state.split(".")[1].replaceAll("-", "+").replaceAll("_", "/")));
    expect(Object.keys(body).sort()).toEqual(["b", "exp", "p"]);
    expect(body.p).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), shown: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(body.exp - Date.now() / 1000).toBeLessThanOrEqual(CONFIRM_SECONDS);
  });

  it("a wrong word asks again, without repeating what was typed", async () => {
    const { state } = await asked(ana, "update_company_settings", CHANGE);
    const again = await formCall(ana, "update_company_settings", CHANGE, typed("hunter2"), state);
    expect(again.result.resultType).toBe("input_required");
    expect(again.result.inputRequests.confirm.params.message).toContain("Type change to go ahead");
    expect(JSON.stringify(again)).not.toContain("hunter2");
    expect(await currencyOf(ana)).toBe("PKR");
  });

  it.each(["decline", "cancel"] as const)("%s does nothing, and can't be turned into a yes", async (action) => {
    const { state } = await asked(ana, "update_company_settings", CHANGE);
    expect(textOf(await formCall(ana, "update_company_settings", CHANGE, { action }, state))).toContain("did not confirm");
    expect(textOf(await formCall(ana, "update_company_settings", CHANGE, typed("change"), state))).toContain("already used");
    expect(await currencyOf(ana)).toBe("PKR");
  });

  it("asks again when what would happen has changed since", async () => {
    const { state } = await asked(ana, "update_company_settings", CHANGE);
    await withOwnerDb((db) => db.query("UPDATE company_settings SET currency = 'EUR' WHERE org_id = $1", [ana.orgId]));
    const again = await formCall(ana, "update_company_settings", CHANGE, typed("change"), state);
    expect(again.result.resultType).toBe("input_required");
    expect(again.result.inputRequests.confirm.params.message).toMatch(/has changed since[\s\S]*EUR becomes USD/);
    expect(await currencyOf(ana)).toBe("EUR");
  });
});

/** The two ways of confirming, driven the same way, so every refusal is tested on both. */
const WAYS = {
  form: {
    ask: async (who: TestUser, args: object = CHANGE) => (await asked(who, "update_company_settings", args)).state,
    confirm: (who: TestUser, state: string | undefined, args: object = CHANGE, tool = "update_company_settings", word = "change") =>
      formCall(who, tool, args, typed(word), state),
  },
  token: {
    ask: async (who: TestUser, args: object = CHANGE) =>
      (await callTool("update_company_settings", args, who.token)).result.structuredContent.confirmation_token as string,
    confirm: (who: TestUser, state: string | undefined, args: object = CHANGE, tool = "update_company_settings", _word = "") =>
      callTool(tool, { ...args, ...(state !== undefined && { confirmation_token: state }) }, who.token),
  },
};

describe.each(["form", "token"] as const)("refuses, with nothing changed (%s)", (way) => {
  const { ask, confirm } = WAYS[way];
  const expectRefused = async (res: any, why: RegExp) => {
    expect(res.result.isError, JSON.stringify(res)).toBe(true);
    expect(textOf(res)).toMatch(why);
    for (const who of [ana, bo]) expect(await currencyOf(who)).toBe("PKR");
  };
  const NOT_VALID = /did nothing: the confirmation isn't valid for this user, company, tool and arguments/;

  it("a missing state", async () => {
    await ask(ana);
    // Without a token, the second call of the fallback is just a first call.
    await expectRefused(await confirm(ana, undefined), way === "form" ? /answer came without the confirmation/ : /^NOT DONE YET/);
  });

  it("a changed state", async () => {
    const state = await ask(ana);
    const [v, body, mac] = state.split(".");
    const open = JSON.parse(atob(body.replaceAll("-", "+").replaceAll("_", "/")));
    const longer = btoa(JSON.stringify({ ...open, exp: open.exp + 3600 })).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    for (const bad of [`${v}.${longer}.${mac}`, `${v}.${body}.${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`, "v1.x.y", "made-up", ""]) {
      await expectRefused(await confirm(ana, bad), NOT_VALID);
    }
  });

  it("an expired state", async () => {
    const state = await ask(ana);
    const later = Date.now() + (CONFIRM_SECONDS + 2) * 1000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await expectRefused(await confirm(ana, state), /more than 5 minutes old/);
  });

  it("another user's state, in the same company", async () => {
    await expectRefused(await confirm(cy, await ask(ana)), NOT_VALID);
  });

  it("a confirmation replayed by a user from another company", async () => {
    const state = await ask(ana);
    // Bo would be asked exactly the same question: only the binding differs.
    await ask(bo);
    await expectRefused(await confirm(bo, state), NOT_VALID);
  });

  it("the same person's state from their other company", async () => {
    await expectRefused(await confirm(anaInB, await ask(ana)), NOT_VALID);
  });

  it("other arguments", async () => {
    await expectRefused(await confirm(ana, await ask(ana), { currency: "EUR" }), NOT_VALID);
  });

  it("another tool", async () => {
    await expectRefused(await confirm(ana, await ask(ana), { email: "other.tool@example.com" }, "invite_member", "other.tool@example.com"), NOT_VALID);
  });

  it("the other way's state: a form's can't be used to skip the form", async () => {
    const other = await WAYS[way === "form" ? "token" : "form"].ask(ana);
    await expectRefused(await confirm(ana, other), NOT_VALID);
  });

  it("someone who lost the right after being asked", async () => {
    const state = await ask(cy);
    const setRole = (role: string) =>
      env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, cy.userId, cy.orgId).run();
    await setRole("staff");
    try {
      await expectRefused(await confirm(cy, state), /^403 Forbidden/);
    } finally {
      await setRole("manager");
    }
  });

  it("a second use, even at the same moment", async () => {
    // An invitation for somebody new: after the first use the question would be
    // the same, so only the used-up confirmation can stop the second.
    const email = `twice-${way}@example.com`;
    const args = { email };
    const state =
      way === "form" ? (await asked(ana, "invite_member", args)).state : (await callTool("invite_member", args, ana.token)).result.structuredContent.confirmation_token;
    const both = await Promise.all([1, 2].map(() => confirm(ana, state, args, "invite_member", email)));
    expect(both.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(textOf(both.find((r) => r.result.isError))).toContain("already used");
    const saved = await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?1 AND email = ?2").bind(ana.orgId, email).first<{ n: number }>();
    expect(saved!.n).toBe(1);
  });
});

describe("a client without forms", () => {
  it("gets a summary and a token first, and the second call does it", async () => {
    const first = (await callTool("update_company_settings", CHANGE, ana.token)).result;
    expect(first.isError).toBe(true);
    expect(first.resultType).not.toBe("input_required");
    expect(first.content[0].text).toMatch(/^NOT DONE YET[\s\S]*Currency: PKR becomes USD[\s\S]*Never confirm for them/);
    expect(first.structuredContent).toMatchObject({ confirmation_required: true, word: "change", summary: expect.stringContaining("PKR becomes USD") });
    expect(await currencyOf(ana)).toBe("PKR");

    const second = (await callTool("update_company_settings", { ...CHANGE, confirmation_token: first.structuredContent.confirmation_token }, ana.token)).result;
    expect(second.isError, JSON.stringify(second)).toBeFalsy();
    expect(await currencyOf(ana)).toBe("USD");
  });
});

describe("every destructive or irreversible tool", () => {
  let cyEmail: string;

  /** [arguments, the word to type, what the message must say]. A new tool with a confirmation fails below until it is here. */
  const cases = (): Record<string, [object, string, RegExp]> => ({
    invite_member: [{ email: "new.manager@example.com", role: "manager" }, "new.manager@example.com", /as a MANAGER[\s\S]*remove them, including you/],
    remove_member: [{ email: cyEmail }, cyEmail, /\(manager\) from your company[\s\S]*lose access at once/],
    update_company_settings: [CHANGE, "change", /PKR becomes USD/],
    place_purchase_order: [{ order_number: "PO-1003" }, "PO-1003", /can't be edited afterwards[\s\S]*Noor Distributors[\s\S]*Ironing spray[\s\S]*Total: 9,480\.00 PKR/], // 12 x 410 + 48 x 95
    cancel_purchase_order: [{ order_number: "PO-1002" }, "PO-1002", /can't be opened again, and what has come already stays/],
    save_products: [{ products: [{ name: "Shampoo", size: "200 ml", reorder_point: 1 }] }, "change", /Shampoo, 200 ml: reorder point 10 becomes 1$/],
    save_supplier: [{ name: "Noor Distributors", phone: "000-9" }, "change", /phone: 000-1000001 becomes 000-9$/],
  });

  beforeAll(async () => {
    await giveSample(ana, "grocery");
    cyEmail = (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(cy.userId).first<{ email: string }>())!.email;
  }, 120_000);

  it("is on this list, and every tool marked destructive has a confirmation", async () => {
    const { tools } = (await everyTool(ana.token));
    const confirming = tools.filter((t: any) => t.inputSchema.properties?.confirmation_token).map((t: any) => t.name);
    expect(confirming.sort()).toEqual(Object.keys(cases()).sort());
    for (const t of tools.filter((t: any) => t.annotations.destructiveHint)) expect(confirming).toContain(t.name);
  });

  it("says what will happen and which word to type, in both ways, and changes nothing", async () => {
    const snapshot = async () => ({
      settings: (await withOwnerDb((db) => db.query("SELECT * FROM company_settings WHERE org_id = $1", [ana.orgId]))).rows,
      members: (await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?1 ORDER BY userId").bind(ana.orgId).all()).results,
      invitations: (await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?1").bind(ana.orgId).first()),
      stock: await stockOf(ana.orgId),
    });
    const before = await snapshot();
    for (const [tool, [args, word, says]] of Object.entries(cases())) {
      // Two calls for each tool would pass the write limit.
      await runInDurableObject(userState(ana), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM calls"));
      const { message, schema } = await asked(ana, tool, args);
      expect(message, tool).toMatch(says);
      expect(Object.keys(schema.properties), tool).toEqual(["typed"]);
      expect(schema.properties.typed.title, tool).toBe(`Type ${word} to confirm`);

      const { result } = await callTool(tool, args, ana.token);
      // The order card must be able to read the question, and some apps give a screen no errors.
      expect(Boolean(result.isError), tool).toBe(!/_purchase_order$/.test(tool));
      expect(result.structuredContent.confirmation_required, tool).toBe(true);
      expect(result.structuredContent, tool).toMatchObject({ confirmation_required: true, word, summary: message });
    }
    expect(await snapshot()).toEqual(before);
  });

  it("asks for a staff invitation too, but not when nothing would change", async () => {
    expect((await asked(ana, "invite_member", { email: "plain.staff@example.com" })).message).toContain("Staff can see all its stock");
    expect((await formCall(ana, "update_company_settings", SETTINGS)).result.structuredContent.settings.currency).toBe("PKR");
  });

});
