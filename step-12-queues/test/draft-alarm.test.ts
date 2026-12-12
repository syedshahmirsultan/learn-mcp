import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { userState } from "../src/state";
import { DRAFT_TTL_MS } from "../src/state/user-state";

// The alarm that clears a draft left untouched for 24 hours. Tests can't wait
// a day, so they move the draft's last change into the past and run the alarm.

type Who = { orgId: string; userId: string };
const who = (userId: string): Who => ({ orgId: "org_alarm", userId });
const tea = { customerEmail: "buyer@example.test", items: [{ product: "Tea", quantity: 2 }] };

const alarmTime = (w: Who) => runInDurableObject(userState(w), (_instance, ctx) => ctx.storage.getAlarm());

/** Makes the draft, and its alarm, `ms` older. */
const age = (w: Who, ms: number) =>
  runInDurableObject(userState(w), async (_instance, ctx) => {
    ctx.storage.sql.exec("UPDATE draft SET updated_at = updated_at - ?", ms);
    await ctx.storage.setAlarm((await ctx.storage.getAlarm())! - ms + 60_000); // a minute ahead, so only the test runs it
  });

describe("the 24-hour draft alarm", () => {
  it("clears an untouched draft, even after the object has left memory", async () => {
    const ana = who("ana");
    await userState(ana).addToDraft(tea);
    await age(ana, DRAFT_TTL_MS);
    await evictDurableObject(userState(ana));
    expect(await runDurableObjectAlarm(userState(ana))).toBe(true);
    expect(await userState(ana).getDraft()).toBeNull();
    expect(await alarmTime(ana)).toBeNull(); // nothing left to wake up for
  });

  it("every change starts the 24 hours again; looking at the draft doesn't", async () => {
    const ben = who("ben");
    const before = Date.now();
    await userState(ben).addToDraft(tea);
    expect(await alarmTime(ben)).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
    expect(await alarmTime(ben)).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS);

    await age(ben, 60 * 60 * 1000);
    const older = await alarmTime(ben);
    await userState(ben).getDraft();
    expect(await alarmTime(ben)).toBe(older);
    await userState(ben).addToDraft({ items: [{ product: "Paper", quantity: 1 }] });
    expect(await alarmTime(ben)).toBeGreaterThanOrEqual(before + DRAFT_TTL_MS);
  });

  it("an alarm that comes too early keeps the draft and sets itself again", async () => {
    const cem = who("cem");
    await userState(cem).addToDraft(tea);
    await age(cem, DRAFT_TTL_MS - 60 * 60 * 1000); // one hour to go
    expect(await runDurableObjectAlarm(userState(cem))).toBe(true);
    expect((await userState(cem).getDraft())?.items).toEqual(tea.items);
    const left = (await alarmTime(cem))! - Date.now();
    expect(left).toBeGreaterThan(59 * 60 * 1000);
    expect(left).toBeLessThanOrEqual(60 * 60 * 1000);
  });

  it("never clears a day-old draft while its order is being saved", async () => {
    const dua = who("dua");
    await userState(dua).addToDraft(tea);
    await age(dua, DRAFT_TTL_MS);
    const begun = await userState(dua).beginSubmit();
    if (begun.status !== "ready") throw new Error(begun.status);
    await runDurableObjectAlarm(userState(dua));
    expect(await userState(dua).getDraft()).not.toBeNull();
    await userState(dua).endSubmit(begun.token, "saved");
    expect(await userState(dua).getDraft()).toBeNull();
    expect(await alarmTime(dua)).toBeNull();
  });

  it("clearing the draft cancels its alarm", async () => {
    const eli = who("eli");
    await userState(eli).addToDraft(tea);
    await userState(eli).clearDraft();
    expect(await runDurableObjectAlarm(userState(eli))).toBe(false);
  });

  it("one user's alarm leaves everyone else's draft alone", async () => {
    const old = who("same");
    const colleague = who("colleague");
    const otherCompany = { orgId: "org_alarm_b", userId: "same" };
    for (const w of [old, colleague, otherCompany]) await userState(w).addToDraft(tea);
    await age(old, DRAFT_TTL_MS);
    await runDurableObjectAlarm(userState(old));
    expect(await userState(old).getDraft()).toBeNull();
    expect(await userState(colleague).getDraft()).not.toBeNull();
    expect(await userState(otherCompany).getDraft()).not.toBeNull();
  });
});
