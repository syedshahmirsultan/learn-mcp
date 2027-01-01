import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bindingOf, CONFIRM_SECONDS } from "../src/confirm/seal";
import { userState } from "../src/state";
import { accessTokenFor, signUpTestUser, type TestUser } from "./auth";
import { withOwnerDb } from "./owner-db";
import { callConfirmed, callTool, everyTool, rpc } from "./rpc";
import { setPlan } from "./plans";
import { seedDemoInto } from "./sales";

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

const SETTINGS = { currency: "PKR", fiscalYearStartMonth: 7, salesThreshold: 100 };
const CHANGE = { currency: "USD" };
const currencyOf = async (who: TestUser) =>
  withOwnerDb(async (db) => (await db.query("SELECT currency FROM company_settings WHERE org_id = $1", [who.orgId])).rows[0].currency as string);

async function join(user: TestUser, admin: TestUser, role: "admin" | "member"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), admin.orgId, user.userId, role, new Date().toISOString())
    .run();
  return { userId: user.userId, orgId: admin.orgId, token: await accessTokenFor(user.userId, admin.orgId) };
}

let ana: TestUser; // admin of company A
let bo: TestUser; // admin of company B
let cy: TestUser; // another admin of company A
let anaInB: TestUser; // Ana again, signed in to company B, where she is an admin too

beforeAll(async () => {
  [ana, bo] = await Promise.all([signUpTestUser("Ana (confirm)"), signUpTestUser("Bo (confirm)")]);
  cy = await join(await signUpTestUser("Cy (confirm)"), ana, "admin");
  anaInB = await join(ana, bo, "admin");
  // On Pro, one report year is a tenth of the month: enough to be asked.
  await setPlan(ana.orgId, "pro");
  await seedDemoInto(ana.orgId);
}, 600_000);

const everyone = () => [ana, bo, cy, anaInB];
beforeEach(async () => {
  for (const who of everyone()) {
    // These tests are about confirmations, not about the write limit.
    await runInDurableObject(userState(who), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM write_calls"));
  }
  // The same settings in both companies, so that both would be shown the same message.
  await withOwnerDb(async (db) => {
    for (const { orgId, userId } of [ana, bo]) {
      await db.query(
        `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by) VALUES ($1, 'PKR', 7, 100, $2)
         ON CONFLICT (org_id) DO UPDATE SET currency = 'PKR', fiscal_year_start_month = 7, sales_threshold = 100, monthly_target = NULL`,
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
    const order = { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 1 }] };
    await expectRefused(await confirm(ana, await ask(ana), order, "create_order", "record"), NOT_VALID);
  });

  it("the other way's state: a form's can't be used to skip the form", async () => {
    const other = await WAYS[way === "form" ? "token" : "form"].ask(ana);
    await expectRefused(await confirm(ana, other), NOT_VALID);
  });

  it("someone who lost the right after being asked", async () => {
    const state = await ask(cy);
    const setRole = (role: string) =>
      env.AUTH_DB.prepare("UPDATE member SET role = ?1 WHERE userId = ?2 AND organizationId = ?3").bind(role, cy.userId, cy.orgId).run();
    await setRole("member");
    try {
      await expectRefused(await confirm(cy, state), /^403 Forbidden/);
    } finally {
      await setRole("admin");
    }
  });

  it("a second use, even at the same moment", async () => {
    const order = { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 1 }] };
    const state =
      way === "form" ? (await asked(ana, "create_order", order)).state : (await callTool("create_order", order, ana.token)).result.structuredContent.confirmation_token;
    const count = () =>
      withOwnerDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [ana.orgId])).rows[0].n as number);
    const before = await count();
    const both = await Promise.all([1, 2].map(() => confirm(ana, state, order, "create_order", "record")));
    expect(both.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(textOf(both.find((r) => r.result.isError))).toContain("already used");
    expect(await count()).toBe(before + 1);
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
  const ORDER = { customerEmail: "ayesha@khanstationers.pk", items: [{ product: "Green Tea (100 bags)", quantity: 2 }] };
  const POLICY = { document_id: "confirm-me", title: "Confirm me", text: "1. The old rule." };
  const PLAYBOOK = { salesTargets: ["Sell more tea"], productTerms: [], signOffSteps: [] };
  let cyEmail: string;
  let reportId: string;

  /** [arguments, the word to type, what the message must say]. A new tool with a confirmation fails below until it is here. */
  const cases = (): Record<string, [object, string, RegExp]> => ({
    add_policy_document: [{ ...POLICY, text: "1. The new rule.\n2. And another." }, "confirm-me", /version 1 with 1 rule, by "Confirm me" with 2 rules[\s\S]*deleted/],
    approve_report: [{ report_id: reportId }, "approve", /2025 sales report, started by you[\s\S]*can't be unpublished/],
    bulk_import_orders: [
      { csv: "order_date,customer_email,product,quantity,unit_price\n2025-11-03,ayesha@khanstationers.pk,Green Tea (100 bags),1,5\n2025-12-01,ayesha@khanstationers.pk,Green Tea (100 bags),1," },
      "import",
      /Import 2 rows[\s\S]*2025-11-03 to 2025-12-01[\s\S]*1 row sets the price[\s\S]*uses 2 imported rows, less than 1% of your company's 5,000/,
    ],
    clear_draft: [{}, "clear", /can't be brought back[\s\S]*3 x Green Tea/],
    create_order: [ORDER, "record", /new order for Ayesha Khan \(ayesha@khanstationers\.pk\)[\s\S]*2 x Green Tea[\s\S]*Total: [\d,]+[\s\S]*No tool can/],
    invite_member: [{ email: "new.admin@example.com", role: "admin" }, "new.admin@example.com", /as an ADMIN[\s\S]*remove members, including you/],
    remove_member: [{ email: cyEmail }, cyEmail, /\(admin\) from your company[\s\S]*lose access at once/],
    generate_sales_report: [{ year: 2025 }, "report", /sales report for 2025[\s\S]*uses 1 report year, 10% of your company's 10 a month on the Pro plan. 9 will be left/],
    start_sales_report: [{ year: 2025 }, "report", /sales report for 2025[\s\S]*uses 1 report year, 10%/],
    submit_draft: [{}, "submit", /draft as a real order for Ayesha Khan[\s\S]*3 x Green Tea/],
    update_company_playbook: [{ ...PLAYBOOK, salesTargets: ["Sell more paper"] }, "replace", /Removed:\n- Sell more tea\nAdded:\n- Sell more paper/],
    update_company_settings: [CHANGE, "change", /PKR becomes USD/],
  });

  beforeAll(async () => {
    cyEmail = (await env.AUTH_DB.prepare('SELECT email FROM "user" WHERE id = ?1').bind(cy.userId).first<{ email: string }>())!.email;
    reportId = crypto.randomUUID();
    await withOwnerDb((db) =>
      db.query("INSERT INTO sales_reports (org_id, report_id, started_by, year, status, report) VALUES ($1, $2, $3, 2025, 'awaiting_approval', '{}')", [ana.orgId, reportId, ana.userId]),
    );
    // A first document or playbook overwrites nothing, but everyone's assistant reads it, so both ask.
    expect((await asked(ana, "add_policy_document", POLICY)).message).toMatch(/Add the policy document "Confirm me"[\s\S]*1 rule/);
    expect((await asked(ana, "update_company_playbook", PLAYBOOK)).message).toMatch(/first sales playbook[\s\S]*Added:\n- Sell more tea/);
    expect((await callConfirmed("add_policy_document", POLICY, ana.token)).result.structuredContent.status).toBe("created");
    expect((await callConfirmed("update_company_playbook", PLAYBOOK, ana.token)).result.isError).toBeFalsy();
    await callTool("add_to_draft", { customerEmail: ORDER.customerEmail, items: [{ product: "Green Tea (100 bags)", quantity: 3 }] }, ana.token);
  }, 300_000);

  it("is on this list, and every tool marked destructive has a confirmation", async () => {
    const { tools } = (await everyTool(ana.token));
    const confirming = tools.filter((t: any) => t.inputSchema.properties?.confirmation_token).map((t: any) => t.name);
    expect(confirming.sort()).toEqual(Object.keys(cases()).sort());
    for (const t of tools.filter((t: any) => t.annotations.destructiveHint)) expect(confirming).toContain(t.name);
  });

  it("says what will happen and which word to type, in both ways, and changes nothing", async () => {
    const snapshot = async () => ({
      db: await withOwnerDb(async (db) => {
        const counts: unknown[] = [];
        for (const table of ["orders", "imports", "policy_passages", "sales_reports", "company_playbook", "company_settings"]) {
          counts.push((await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [ana.orgId])).rows[0].n);
        }
        counts.push((await db.query("SELECT sales_targets FROM company_playbook WHERE org_id = $1", [ana.orgId])).rows);
        counts.push((await db.query("SELECT status FROM sales_reports WHERE report_id = $1", [reportId])).rows);
        return counts;
      }),
      members: (await env.AUTH_DB.prepare("SELECT userId FROM member WHERE organizationId = ?1 ORDER BY userId").bind(ana.orgId).all()).results,
      invitations: (await env.AUTH_DB.prepare("SELECT count(*) AS n FROM invitation WHERE organizationId = ?1").bind(ana.orgId).first()),
      draft: await userState(ana).getDraft(),
    });
    const before = await snapshot();
    for (const [tool, [args, word, says]] of Object.entries(cases())) {
      // Two calls for each tool would pass the write limit.
      await runInDurableObject(userState(ana), (_instance, ctx) => void ctx.storage.sql.exec("DELETE FROM write_calls"));
      const { message, schema } = await asked(ana, tool, args);
      expect(message, tool).toMatch(says);
      expect(Object.keys(schema.properties), tool).toEqual(["typed"]);
      expect(schema.properties.typed.title, tool).toBe(`Type ${word} to confirm`);

      const { result } = await callTool(tool, args, ana.token);
      // The order form calls create_order, and ChatGPT gives a widget an error as an exception.
      if (tool === "create_order") expect(result.isError, tool).toBeFalsy();
      else expect(result.isError, tool).toBe(true);
      expect(result.structuredContent, tool).toMatchObject({ confirmation_required: true, word, summary: message });
    }
    expect(await snapshot()).toEqual(before);
    // Over twenty calls, each with its own connections to Neon.
  }, 300_000);

  it("asks for a member's invitation too, but not when nothing would change", async () => {
    expect((await asked(ana, "invite_member", { email: "plain.member@example.com" })).message).toContain("A member can read all its sales");
    expect((await formCall(ana, "update_company_settings", SETTINGS)).result.structuredContent.settings.currency).toBe("PKR");
  });

  it("a draft that changed after the question is asked about again, not submitted", async () => {
    const { state } = await asked(ana, "submit_draft", {});
    await callTool("add_to_draft", { items: [{ product: "Green Tea (100 bags)", quantity: 500 }] }, ana.token);
    const again = await formCall(ana, "submit_draft", {}, typed("submit"), state);
    expect(again.result.inputRequests.confirm.params.message).toMatch(/has changed since[\s\S]*503 x Green Tea/);
    expect((await userState(ana).getDraft())?.items).toEqual([{ product: "Green Tea (100 bags)", quantity: 503 }]);
  });
});
