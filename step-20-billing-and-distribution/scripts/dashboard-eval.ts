/**
 * npm run eval:dashboard              writes evals/dashboard-results.md
 * npm run eval:dashboard -- setup     shows the three prompts to send once, before the first run
 * npm run eval:dashboard -- claude    records a run in Claude, prompt by prompt
 * npm run eval:dashboard -- chatgpt   the same in ChatGPT
 * npm run eval:dashboard -- claude 4 9   only these prompts, also to replace a result
 * npm run eval:dashboard -- check     asks again about the widgets that don't fit the server's log
 *
 * It shows each prompt and copies it, so you can paste it into a NEW chat. Then
 * it asks what you saw. Every answer is saved at once: stop with Ctrl+C, and
 * the next run goes on with the first prompt that has no result.
 *
 * You say which widget appeared and whether the answer is right. The tools come
 * from the production server's own log, because the apps show a tool's title and
 * not its name. That needs cf, signed in to the Cloudflare account. Without it,
 * the script asks you for the names. Don't use the server for anything else
 * during a run: those calls would be counted too.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { ENVIRONMENTS } from "../environments.ts";
import { APPS, possibleWidgets, resultsPage, score, type App, type DashboardPrompt, type Results } from "../src/evals/dashboard-eval.ts";

const evals = join(dirname(fileURLToPath(import.meta.url)), "..", "evals");
const file = join(evals, "dashboard-results.json");
const set = JSON.parse(readFileSync(join(evals, "dashboard-prompts.json"), "utf8")) as { setup: string[]; changesData: string[]; prompts: DashboardPrompt[] };
const changesData = new Set(set.changesData);
const readResults = (): Results => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Results) : {});
let results = readResults();
const [what, ...only] = process.argv.slice(2);
const input = createInterface({ input: process.stdin, output: process.stdout });
// Line by line, so a run can also be piped in. The end of the input stops it.
const lines = input[Symbol.asyncIterator]();

if (what === "setup") {
  input.close();
  console.log("Send these three once, in one app, as an admin of the test company. Say yes when it asks you to confirm.\n");
  set.setup.forEach((p, i) => console.log(`--- ${i + 1} ---\n${p}\n`));
} else if (what === undefined) {
  input.close();
  save();
} else if (what === "check") {
  await check();
} else if (what in APPS) {
  await record(what as App);
} else {
  input.close();
  console.error(`Unknown word "${what}". Use setup, claude, chatgpt or check, or nothing to write the results page.`);
  process.exitCode = 1;
}

function save(app?: App): void {
  // Only this run's app is written over, so a correction to the other app's results is kept.
  results = app ? { ...readResults(), [app]: results[app] } : results;
  if (Object.keys(results).length) writeFileSync(file, `${JSON.stringify(results, null, 2)}\n`);
  writeFileSync(join(evals, "dashboard-results.md"), resultsPage(set.prompts, results, changesData));
  console.log("Saved in evals/dashboard-results.md.");
}

async function record(app: App): Promise<void> {
  const mine = (results[app] ??= {});
  const todo = set.prompts.filter((p) => (only.length ? only.includes(String(p.id)) : !mine[p.id]));
  if (!todo.length) input.close();
  if (!todo.length) return console.log(`Every prompt has a result for ${APPS[app]}. To replace one, add its number.`);
  for (const p of todo) {
    console.log(`\n=== ${p.id} of ${set.prompts.length}, in a new ${APPS[app]} chat${copy(p.prompt) ? " (copied: paste it once)" : ""} ===\n${p.prompt}\n`);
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

/** The chats are still there, so nothing has to be run again. */
async function check(): Promise<void> {
  for (const app of Object.keys(APPS) as App[]) {
    for (const p of set.prompts) {
      const seen = results[app]?.[p.id];
      if (!seen || seen.checked) continue;
      console.log(`\n=== Open your ${APPS[app]} chat for prompt ${p.id} ===\n${p.prompt}\n`);
      await judgeIt(app, p, seen.tools, seen.on, seen.note);
    }
  }
  input.close();
  console.log("Nothing left to check.");
}

/** Asks what only a person can see. There is no default: Enter must never record something nobody saw. */
async function judgeIt(app: App, p: DashboardPrompt, tools: string[], on: string, before = ""): Promise<void> {
  console.log(`Tools called: ${tools.join(", ") || "none"}\nRight when: ${p.right}`);
  const widgets: string[] = [];
  for (const widget of possibleWidgets(tools)) if (await yes(`Did the ${widget} widget appear in the chat? (y/n) `)) widgets.push(widget);
  const right = await yes("Was the answer right? (y/n) ");
  const note = (await answer(`A note, or Enter${before && ` to keep "${before}"`}: `)) || before;
  const seen = { tools, widgets, checked: true, right, note, on };
  (results[app] ??= {})[p.id] = seen;
  save(app);
  const s = score(p, seen, changesData);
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
    { key: "$metadata.service", operation: "eq", type: "string", value: ENVIRONMENTS.production.worker },
  ];
  const args = ["--view", "events", "--limit", "200", "--query-id", "dashboard-eval", "--preview", "--timeframe-from", String(from), "--timeframe-to", String(Date.now())];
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
