/**
 * Turns "last quarter" into dates. The SERVER does this, not the model: only
 * the server knows today's date for sure and when the company's financial year
 * starts. Pure functions, with today passed in, so the tests can pick the day.
 *
 * Every day is a YYYY-MM-DD string, in UTC like the rest of the server.
 */
export const PERIOD_NAMES = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "last_year"] as const;
export type PeriodName = (typeof PERIOD_NAMES)[number];

export const COMPARE_NAMES = ["previous_period", "same_period_last_year", "none"] as const;
export type CompareName = (typeof COMPARE_NAMES)[number];

export interface Range {
  from: string;
  to: string;
}
export interface Period extends Range {
  /** Its real last day. Later than `to` while the period is still running. */
  end: string;
  /** Still running, so `to` is today. */
  soFar: boolean;
  /** How many calendar months it is, or null when it isn't whole months. */
  months: number | null;
}

/** Midnight UTC of a day. Month 14 or day 0 roll over, as Date.UTC does. */
const day = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const parts = (date: string) => date.split("-").map(Number) as [number, number, number];
const addDays = (date: string, n: number) => {
  const [y, m, d] = parts(date);
  return day(y, m, d + n);
};
/** The number of days from one to the other, counting both. */
const daysIn = ({ from, to }: Range) => (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
const monthStart = (date: string) => `${date.slice(0, 7)}-01`;
const monthEnd = (date: string) => {
  const [y, m] = parts(date);
  return day(y, m + 1, 0);
};
/** The same day n months later, or that month's last day if it is shorter. */
export const addMonths = (date: string, n: number) => {
  const [y, m, d] = parts(date);
  const first = day(y, m + n, 1);
  const last = monthEnd(first);
  const same = `${first.slice(0, 7)}-${String(d).padStart(2, "0")}`;
  return same < last ? same : last;
};
const monthsBetween = (from: string, to: string) => {
  const [y1, m1] = parts(from);
  const [y2, m2] = parts(to);
  return (y2 - y1) * 12 + (m2 - m1) + 1;
};

/** A range up to today, or null when it hasn't started yet. */
export function periodOf({ from, to }: Range, today: string): Period | null {
  if (from > today) return null;
  const whole = from === monthStart(from) && to === monthEnd(to);
  return { from, to: to > today ? today : to, end: to, soFar: to > today, months: whole ? monthsBetween(from, to) : null };
}

/** The dates of a named period. `yearStartsIn`: the financial year's first month, 1 to 12. */
export function namedPeriod(name: PeriodName, today: string, yearStartsIn: number): Period {
  const [which, unit] = name.split("_") as ["this" | "last", "month" | "quarter" | "year"];
  const length = { month: 1, quarter: 3, year: 12 }[unit];
  const intoYear = (parts(today)[1] - yearStartsIn + 12) % 12;
  const thisOne = addMonths(monthStart(today), -(intoYear % length));
  const from = which === "this" ? thisOne : addMonths(thisOne, -length);
  // It has always started, so never null.
  return periodOf({ from, to: monthEnd(addMonths(from, length - 1)) }, today)!;
}

/**
 * What to compare a period with. One that is still running is compared with
 * the same number of days of the earlier one: 10 days against a whole month
 * would always look like a fall.
 */
export function comparedWith(period: Period, compare: CompareName): Range | null {
  if (compare === "none") return null;
  const { from, end, soFar, months } = period;
  const full = daysIn({ from, to: end });
  const back = compare === "same_period_last_year" ? 12 : months;
  // Not whole months: as many days, just before it.
  const start = back === null ? addDays(from, -full) : addMonths(from, -back);
  const last = back === null ? addDays(from, -1) : months === null ? addMonths(end, -back) : monthEnd(addMonths(start, months - 1));
  const sameDays = addDays(start, daysIn(period) - 1);
  return { from: start, to: soFar && sameDays < last ? sameDays : last };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** For people: "November 2026" is "Nov 2026", a quarter "Jul to Sep 2026", anything else "3 Dec to 9 Dec 2026". */
export function describeRange({ from, to }: Range): string {
  const [y1, m1, d1] = parts(from);
  const [y2, m2, d2] = parts(to);
  const whole = from === monthStart(from) && to === monthEnd(to);
  const a = whole ? MONTHS[m1 - 1] : `${d1} ${MONTHS[m1 - 1]}`;
  const b = whole ? MONTHS[m2 - 1] : `${d2} ${MONTHS[m2 - 1]}`;
  if (a === b && y1 === y2) return `${b} ${y2}`;
  return `${a}${y1 === y2 ? "" : ` ${y1}`} to ${b} ${y2}`;
}

/** Every month from one day's month to another's, as YYYY-MM. */
export const monthsIn = ({ from, to }: Range): string[] =>
  Array.from({ length: monthsBetween(from, to) }, (_, i) => addMonths(monthStart(from), i).slice(0, 7));

/** The months a trend shows: `count` of them, ending with the period's last. */
export const trendUpTo = ({ to }: Range, count: number): Range => ({ from: addMonths(monthStart(to), 1 - count), to });
