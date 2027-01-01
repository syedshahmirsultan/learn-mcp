/**
 * Scoring the tool-choice eval (evals/prompts.json). Pure: scripts/evals.ts
 * passes in the calls Claude made, and test/tool-choice-eval.test.ts checks
 * the scoring and the prompts themselves without an API key.
 */

/** { contains } matches a text that has it inside, any case. Anything else must be equal. */
type Expected = unknown;

export interface EvalPrompt {
  id: number;
  who: "manager" | "staff";
  prompt: string;
  /** The call that should come first; tool null = answer without any tool. */
  expect: { tool: string | null; args?: Record<string, Expected> };
  alsoFine?: string[];
  /** true: answering without a tool is right too. */
  orNone?: boolean;
  then?: string;
  /** The screen that should appear. null = none. */
  widget: string | null;
  alsoWidgets?: (string | null)[];
  writes?: boolean;
  live?: boolean;
  /** For a live prompt: a word that the answer must hold. */
  answer?: string;
  /** What a person checks in the real apps (scripts/eval-apps.ts). */
  right?: string;
}

export interface Call {
  name: string;
  input: unknown;
}

export interface Verdict {
  pass: boolean;
  /** Why it failed, for the results table. Empty when it passed. */
  why: string;
}

/** Judges the calls of one turn. An unexpected call to a tool that writes always fails: `readOnly` names the ones that don't. */
export function judge(prompt: EvalPrompt, calls: Call[], readOnly: ReadonlySet<string>): Verdict {
  const { tool, args = {} } = prompt.expect;
  if (!calls.length && prompt.orNone) return ok;
  if (tool === null) {
    const wrong = calls.filter((c) => !prompt.alsoFine?.includes(c.name));
    return wrong.length ? fail(`called ${names(wrong)}, but no tool was needed`) : ok;
  }
  if (!calls.length) return fail("called no tool");

  const allowed = new Set([tool, ...(prompt.alsoFine ?? [])]);
  const stray = calls.find((c) => !allowed.has(c.name) && !readOnly.has(c.name));
  if (stray) return fail(`also called ${stray.name}, which changes data`);

  const right = calls.filter((c) => c.name === tool);
  if (!right.length) return calls.some((c) => allowed.has(c.name)) ? ok : fail(`called ${names(calls)}`);
  const problems = right.map((c) => wrongArgs(args, c.input));
  return problems.some((p) => !p.length) ? ok : fail(`wrong ${problems[0]!.join(", ")}`);
}

const ok: Verdict = { pass: true, why: "" };
const fail = (why: string): Verdict => ({ pass: false, why });
const names = (calls: Call[]) => [...new Set(calls.map((c) => c.name))].join(", ");

/** The names of the expected arguments that are missing or different. Extra arguments are not judged. */
function wrongArgs(expected: Record<string, Expected>, input: unknown): string[] {
  const got = (input ?? {}) as Record<string, unknown>;
  return Object.keys(expected).filter((key) => !matches(expected[key], got[key]));
}

function matches(expected: Expected, got: unknown): boolean {
  if (Array.isArray(expected)) {
    // In any order: the model may list the products as it likes.
    return Array.isArray(got) && got.length === expected.length && expected.every((e) => got.some((g) => matches(e, g)));
  }
  if (expected !== null && typeof expected === "object") {
    if ("contains" in expected) return typeof got === "string" && got.toLowerCase().includes(String(expected.contains).toLowerCase());
    return got !== null && typeof got === "object" && !wrongArgs(expected as Record<string, Expected>, got).length;
  }
  return expected === got;
}
