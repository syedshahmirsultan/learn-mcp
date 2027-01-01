/**
 * npm run eval:apps                   writes the results into NOTES.md
 * npm run eval:apps -- claude         records a run in claude.ai, prompt by prompt
 * npm run eval:apps -- desktop        the same in Claude Desktop
 * npm run eval:apps -- chatgpt        the same in ChatGPT
 * npm run eval:apps -- claude 4 9     only these prompts, also to replace a result
 *
 * How to prepare the test companies: evals/README.md.
 *
 * It shows each prompt and copies it, so you can paste it into a NEW chat. Then
 * it asks what you saw. Every answer is saved at once: stop with Ctrl+C, and
 * the next run goes on with the first prompt that has no result.
 *
 * You say which screen appeared and whether the answer is right. The tools come
 * from the STAGING server's own log, because the apps show a tool's title and
 * not its name. That needs cf, signed in to the Cloudflare account. Without it,
 * the script asks you for the names. Don't use staging for anything else during
 * a run: those calls would be counted too.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { ENVIRONMENTS } from "../environments.ts";
import { APPS, intoNotes, possibleScreens, resultsTables, score, type App, type Results } from "../src/evals/app-run.ts";
import type { EvalPrompt } from "../src/evals/tool-choice.ts";

const evals = join(dirname(fileURLToPath(import.meta.url)), "..", "evals");
const file = join(evals, "app-results.json");
const notes = join(evals, "..", "NOTES.md");
const { prompts } = JSON.parse(readFileSync(join(evals, "prompts.json"), "utf8")) as { prompts: EvalPrompt[] };
const readResults = (): Results => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Results) : {});
let results = readResults();
const [what, ...only] = process.argv.slice(2);
const input = createInterface({ input: process.stdin, output: process.stdout });
// Line by line, so a run can also be piped in. The end of the input stops it.
const lines = input[Symbol.asyncIterator]();

if (what === undefined) {
  input.close();
  save();
} else if (what in APPS) {
  await record(what as App);
} else {
  input.close();
  console.error(`Unknown word "${what}". Use claude, desktop or chatgpt, or nothing to write the results into NOTES.md.`);
  process.exitCode = 1;
}

function save(app?: App): void {
  // Only this run's app is written over, so a correction to the other app's results is kept.
  results = app ? { ...readResults(), [app]: results[app] } : results;
  if (Object.keys(results).length) writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(notes, intoNotes(readFileSync(notes, "utf8"), resultsTables(prompts, results)));
  console.log("Saved in NOTES.md.");
}

async function record(app: App): Promise<void> {
  const mine = (results[app] ??= {});
  const todo = prompts.filter((p) => (only.length ? only.includes(String(p.id)) : !mine[p.id]));
  if (!todo.length) input.close();
  if (!todo.length) return console.log(`Every prompt has a result for ${APPS[app]}. To replace one, add its number.`);
  for (const p of todo) {
    console.log(`\n=== ${p.id} of ${prompts.length}, as the test ${p.who}, in a new ${APPS[app]} chat${copy(p.prompt) ? " (copied: paste it once)" : ""} ===\n${p.prompt}\n`);
    const shownAt = Date.now();
    await answer("Press Enter when the app has finished its answer. ");
    console.log("Reading the server's log. This takes up to half a minute...");
    let tools = await settledLog(shownAt);
    while (!tools) {
      const typed = (await answer("The log can't be read. Which tools were called? (names such as show_dashboard, with commas, or none) ")).split(/[\s,]+/).filter((t) => t && t !== "none");
      if (typed.every((t) => /^[a-z]+(_[a-z]+)*$/.test(t) && (t.includes("_") || t === "whoami"))) tools = typed;
    }
    await judgeIt(app, p, tools, new Date().toISOString().slice(0, 10));
  }
  input.close();
}

/** Asks what only a person can see. There is no default: Enter must never record something nobody saw. */
async function judgeIt(app: App, p: EvalPrompt, tools: string[], on: string): Promise<void> {
  console.log(`Tools called: ${tools.join(", ") || "none"}\nRight when: ${p.right}`);
  const screens: string[] = [];
  for (const screen of possibleScreens(tools)) if (await yes(`Did the ${screen} screen appear in the chat? (y/n) `)) screens.push(screen);
  const right = await yes("Was the answer right? (y/n) ");
  const note = await answer("A note, or Enter: ");
  const seen = { tools, screens, right, note, on };
  (results[app] ??= {})[p.id] = seen;
  save(app);
  const s = score(p, seen);
  console.log(s.pass ? "PASS" : `FAIL: ${s.why}`);
}

async function yes(question: string): Promise<boolean> {
  let text = "";
  while (!/^[yn]/i.test(text)) text = await answer(question);
  return /^y/i.test(text);
}

async function answer(question: string): Promise<string> {
  process.stdout.write(question);
  const { value, done } = await lines.next();
  if (done) {
    console.log("\nStopped. The results so far are saved.");
    process.exit(0);
  }
  return (value as string).trim();
}

/** Puts the prompt on the clipboard (Windows or macOS). Elsewhere you copy it yourself. */
function copy(text: string): boolean {
  const command = process.platform === "win32" ? "clip" : process.platform === "darwin" ? "pbcopy" : null;
  return command !== null && process.stdin.isTTY === true && spawnSync(command, { input: text }).status === 0;
}

/**
 * A log line arrives some seconds after its call, so one quick read can miss
 * calls. This reads until two reads in a row agree, and believes "no tool"
 * only after about 25 seconds.
 */
async function settledLog(from: number): Promise<string[] | null> {
  const until = Date.now() + 25_000;
  let last: string[] | null = null;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const now = fromLog(from);
    if (now === null) return null;
    if ((now.length && now.join() === last?.join()) || Date.now() > until) return now;
    last = now;
  }
}

/** The tools called since `from`, in order, from the server's tool_call lines (src/observe/tool-calls.ts). null: the log can't be read. */
function fromLog(from: number): string[] | null {
  const filters = [
    { key: "event", operation: "eq", type: "string", value: "tool_call" },
    { key: "$metadata.service", operation: "eq", type: "string", value: ENVIRONMENTS.staging.worker },
  ];
  const args = ["--view", "events", "--limit", "200", "--query-id", "eval-apps", "--preview", "--timeframe-from", String(from), "--timeframe-to", String(Date.now())];
  const cf = join(evals, "..", "node_modules", "cf", "bin", "cf");
  const run = spawnSync(process.execPath, [cf, "o11y", "telemetry", "query", ...args, "--parameters-filters", JSON.stringify(filters)], { encoding: "utf8", cwd: join(evals, ".."), timeout: 30_000 });
  try {
    const answer = JSON.parse(run.stdout) as { events?: { events?: { timestamp: number; source: { tool: string } }[] } };
    if (!answer.events?.events) return null;
    return answer.events.events.sort((a, b) => a.timestamp - b.timestamp).map((e) => e.source.tool);
  } catch {
    return null;
  }
}
