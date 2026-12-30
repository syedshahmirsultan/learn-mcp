/**
 * Compares a tool's structured result with an oracle answer. Pure:
 * scripts/oracle.ts passes in what the server returned, and
 * test/oracle-check.test.ts proves that a wrong number is caught.
 *
 * The match rule (verification/oracle.md): money to the cent, everything else
 * exact. The oracle names only the fields it has an answer for, and the result
 * may hold others. A list must have the same length and the same order.
 */
export function mismatches(expected: unknown, actual: unknown, path = "result"): string[] {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return [`${path}: expected a list, got ${show(actual)}`];
    if (actual.length !== expected.length) return [`${path}: expected ${expected.length} rows, got ${actual.length}`];
    return expected.flatMap((item, i) => mismatches(item, actual[i], `${path}[${i + 1}]`));
  }
  if (expected !== null && typeof expected === "object") {
    if (actual === null || typeof actual !== "object") return [`${path}: expected an object, got ${show(actual)}`];
    return Object.entries(expected).flatMap(([key, value]) => mismatches(value, (actual as Record<string, unknown>)[key], `${path}.${key}`));
  }
  if (typeof expected === "number" && typeof actual === "number") {
    // Compare whole cents, so 0.1 + 0.2 equals 0.3 but one cent more is caught.
    return Math.round(expected * 100) === Math.round(actual * 100) ? [] : [`${path}: expected ${expected}, got ${actual}`];
  }
  return expected === actual ? [] : [`${path}: expected ${show(expected)}, got ${show(actual)}`];
}

const show = (value: unknown) => (value === undefined ? "nothing" : JSON.stringify(value).slice(0, 200));
