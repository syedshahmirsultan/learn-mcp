/**
 * The release gate: has the tool-choice eval's pass rate dropped below the
 * saved baseline (evals/tool-choice-baseline.json)? Pure, so
 * test/pass-rate.test.ts checks it without an API key.
 */
export interface Score {
  passed: number;
  of: number;
}
export interface Scores {
  /** The model that was asked. Scores of two models can't be compared. */
  model: string;
  /** Part 1 and part 2 of scripts/evals.ts. null in the baseline: not measured yet. */
  choice: Score | null;
  live: Score | null;
}

/** Why this release must stop. Empty: it may go on. Whatever can't be compared stops it too. */
export function drops(baseline: Scores, now: Scores): string[] {
  if (baseline.model !== now.model) return [`the baseline was measured with ${baseline.model}, and this run used ${now.model}`];
  return (["choice", "live"] as const).flatMap((part) => {
    const [before, after] = [baseline[part], now[part]];
    if (!before?.of) return [`${part}: there is no baseline yet`];
    if (!after?.of) return [`${part}: nothing was measured`];
    // Whole numbers, so rounding can't hide a drop: a/b < c/d is a*d < c*b.
    const lower = after.passed * before.of < before.passed * after.of;
    return lower ? [`${part}: ${after.passed} of ${after.of} passed, and the baseline is ${before.passed} of ${before.of}`] : [];
  });
}
