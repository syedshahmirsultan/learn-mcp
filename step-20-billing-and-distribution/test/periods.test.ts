import { describe, expect, it } from "vitest";
import { comparedWith, describeRange, monthsIn, namedPeriod, periodOf, trendUpTo } from "../src/sales/periods";

const TODAY = "2026-12-30";
const dates = (p: { from: string; to: string } | null) => p && [p.from, p.to];

describe("a period by name", () => {
  it.each([
    ["this_month", 1, "2026-12-01", "2026-12-30"],
    ["last_month", 1, "2026-11-01", "2026-11-30"],
    ["this_quarter", 1, "2026-10-01", "2026-12-30"],
    ["last_quarter", 1, "2026-07-01", "2026-09-30"],
    ["this_year", 1, "2026-01-01", "2026-12-30"],
    ["last_year", 1, "2025-01-01", "2025-12-31"],
    // A financial year from July (Pakistan) has the same quarters; one from February doesn't.
    ["this_year", 7, "2026-07-01", "2026-12-30"],
    ["last_year", 7, "2025-07-01", "2026-06-30"],
    ["last_quarter", 7, "2026-07-01", "2026-09-30"],
    ["this_quarter", 2, "2026-11-01", "2026-12-30"],
    ["last_quarter", 2, "2026-08-01", "2026-10-31"],
  ] as const)("%s, with a year from month %i, is %s to %s", (name, start, from, to) => {
    expect(dates(namedPeriod(name, TODAY, start))).toEqual([from, to]);
  });

  it("crosses the new year", () => {
    expect(dates(namedPeriod("last_month", "2027-01-05", 1))).toEqual(["2026-12-01", "2026-12-31"]);
    expect(dates(namedPeriod("last_quarter", "2027-01-05", 1))).toEqual(["2026-10-01", "2026-12-31"]);
    expect(dates(namedPeriod("this_year", "2027-01-05", 7))).toEqual(["2026-07-01", "2027-01-05"]);
  });

  it("is only 'so far' until its last day", () => {
    expect(namedPeriod("this_month", TODAY, 1)).toMatchObject({ soFar: true, end: "2026-12-31", months: 1 });
    expect(namedPeriod("this_month", "2026-12-31", 1).soFar).toBe(false);
  });
});

describe("exact dates", () => {
  it("stop at today, and are refused when they haven't begun", () => {
    expect(periodOf({ from: "2026-12-01", to: "2027-01-31" }, TODAY)).toMatchObject({ to: TODAY, soFar: true, months: 2 });
    expect(periodOf({ from: "2026-12-31", to: "2026-12-31" }, TODAY)).toBeNull();
  });
  it("know whether they are whole months", () => {
    expect(periodOf({ from: "2024-02-01", to: "2024-02-29" }, TODAY)?.months).toBe(1);
    expect(periodOf({ from: "2024-02-01", to: "2024-02-28" }, TODAY)?.months).toBeNull();
  });
});

describe("what it is compared with", () => {
  const compare = (from: string, to: string, how: "previous_period" | "same_period_last_year", today = TODAY) => dates(comparedWith(periodOf({ from, to }, today)!, how));

  it("whole months with as many whole months, however long those are", () => {
    expect(compare("2026-11-01", "2026-11-30", "previous_period")).toEqual(["2026-10-01", "2026-10-31"]);
    expect(compare("2026-07-01", "2026-09-30", "previous_period")).toEqual(["2026-04-01", "2026-06-30"]);
    expect(compare("2025-02-01", "2025-02-28", "same_period_last_year")).toEqual(["2024-02-01", "2024-02-29"]);
  });
  it("a running period with the same number of days", () => {
    expect(compare("2026-12-01", "2026-12-31", "previous_period", "2026-12-10")).toEqual(["2026-11-01", "2026-11-10"]);
    expect(compare("2026-10-01", "2026-12-31", "previous_period", "2026-10-05")).toEqual(["2026-07-01", "2026-07-05"]);
    // The 30th of March has no match in February, so it stops at the end of February.
    expect(compare("2026-03-01", "2026-03-31", "previous_period", "2026-03-30")).toEqual(["2026-02-01", "2026-02-28"]);
  });
  it("other days with as many days just before, or the same days last year", () => {
    expect(compare("2026-12-08", "2026-12-14", "previous_period")).toEqual(["2026-12-01", "2026-12-07"]);
    expect(compare("2026-12-08", "2026-12-14", "same_period_last_year")).toEqual(["2025-12-08", "2025-12-14"]);
    expect(compare("2024-02-10", "2024-02-29", "same_period_last_year")).toEqual(["2023-02-10", "2023-02-28"]);
  });
  it("nothing, when not asked", () => {
    expect(comparedWith(namedPeriod("last_month", TODAY, 1), "none")).toBeNull();
  });
});

describe("months and words", () => {
  it("lists every month, also across a year, and the 12 up to a period's end", () => {
    expect(monthsIn({ from: "2025-11-15", to: "2026-02-01" })).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    const trend = trendUpTo({ from: "2026-11-01", to: "2026-11-30" }, 12);
    expect(dates(trend)).toEqual(["2025-12-01", "2026-11-30"]);
    expect(monthsIn(trend)).toHaveLength(12);
  });
  it.each([
    ["2026-11-01", "2026-11-30", "Nov 2026"],
    ["2026-07-01", "2026-09-30", "Jul to Sep 2026"],
    ["2025-07-01", "2026-06-30", "Jul 2025 to Jun 2026"],
    ["2026-12-01", "2026-12-30", "1 Dec to 30 Dec 2026"],
    ["2026-12-30", "2026-12-30", "30 Dec 2026"],
  ])("%s to %s is %s", (from, to, words) => {
    expect(describeRange({ from, to })).toBe(words);
  });
});
