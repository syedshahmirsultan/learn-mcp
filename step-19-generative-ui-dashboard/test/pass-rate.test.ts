import { describe, expect, it } from "vitest";
import saved from "../evals/tool-choice-baseline.json";
import set from "../evals/prompts.json";
import { drops, type Scores } from "../src/evals/pass-rate";

const scores = (choice: Scores["choice"], live: Scores["live"], model = "m"): Scores => ({ model, choice, live });
const baseline = scores({ passed: 27, of: 30 }, { passed: 9, of: 10 });

describe("the release gate", () => {
  it("lets the same or a better pass rate through", () => {
    expect(drops(baseline, baseline)).toEqual([]);
    expect(drops(baseline, scores({ passed: 30, of: 30 }, { passed: 10, of: 10 }))).toEqual([]);
  });

  it("stops one prompt fewer, in either part, even if the other part improved", () => {
    expect(drops(baseline, scores({ passed: 26, of: 30 }, { passed: 10, of: 10 }))).toEqual([expect.stringMatching(/^choice: 26 of 30/)]);
    expect(drops(baseline, scores({ passed: 30, of: 30 }, { passed: 8, of: 10 }))).toEqual([expect.stringMatching(/^live: 8 of 10/)]);
  });

  it("compares rates, so more prompts with the same number of passes is a drop", () => {
    expect(drops(baseline, scores({ passed: 27, of: 31 }, { passed: 9, of: 10 }))).toHaveLength(1);
    expect(drops(baseline, scores({ passed: 36, of: 40 }, { passed: 18, of: 20 }))).toEqual([]);
  });

  it("stops what it can't compare: no baseline, nothing measured, another model", () => {
    expect(drops(scores(null, null), baseline)).toHaveLength(2);
    expect(drops(scores({ passed: 0, of: 0 }, baseline.live), baseline)).toHaveLength(1);
    expect(drops(baseline, scores(baseline.choice, null))).toEqual(["live: nothing was measured"]);
    expect(drops(baseline, { ...baseline, model: "other" })).toHaveLength(1);
  });

  it("has a saved baseline that fits the prompts", () => {
    const { choice, live } = saved as Scores;
    for (const [score, most] of [[choice, set.prompts.length], [live, set.prompts.filter((p) => "live" in p && p.live).length]] as const) {
      if (!score) continue; // not measured yet
      expect(score.of).toBeLessThanOrEqual(most);
      expect(score.passed).toBeLessThanOrEqual(score.of);
    }
  });
});
