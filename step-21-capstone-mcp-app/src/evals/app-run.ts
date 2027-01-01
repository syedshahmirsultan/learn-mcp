/**
 * Scoring the 25 prompts (evals/prompts.json) as a person runs them in claude.ai,
 * Claude Desktop and ChatGPT. Pure: scripts/eval-apps.ts asks the questions and
 * saves the answers, and test/app-run.test.ts checks this.
 */
import type { EvalPrompt } from "./tool-choice.ts";

export const APPS = { claude: "claude.ai", desktop: "Claude Desktop", chatgpt: "ChatGPT" } as const;
export type App = keyof typeof APPS;

/** The screen each tool opens. A screen can't appear unless its tool was called. */
export const SCREEN_OF: Readonly<Record<string, string>> = {
  show_stock: "stock-table",
  open_reorder_form: "reorder-form",
  show_purchase_order: "order-card",
  save_draft_order: "order-card",
  place_purchase_order: "order-card",
  cancel_purchase_order: "order-card",
  receive_delivery: "order-card",
  show_dashboard: "dashboard",
  get_my_plan: "plan-usage",
};

/** The tools that can change something. test/app-run.test.ts compares this with the server. */
export const CHANGES_DATA: ReadonlySet<string> = new Set([
  "record_stock_movement", "record_stock_counts", "save_draft_order", "receive_delivery",
  "place_purchase_order", "cancel_purchase_order", "save_products", "save_supplier",
  "invite_member", "remove_member", "update_company_settings", "upgrade_plan",
]);

/** The screens that these calls could have opened, each once. */
export const possibleScreens = (tools: string[]): string[] => [...new Set(tools.flatMap((t) => SCREEN_OF[t] ?? []))];

/** What the person saw for one prompt in one app. */
export interface Seen {
  /** Every Stockroom tool that was called, in order. Empty: none. */
  tools: string[];
  screens: string[];
  /** The answer fits the prompt's `right`. */
  right: boolean;
  note: string;
  on: string;
}
export type Results = Partial<Record<App, Record<string, Seen>>>;

export interface Score {
  tool: boolean;
  screen: boolean;
  right: boolean;
  pass: boolean;
  why: string;
}

export function score(p: EvalPrompt, seen: Seen): Score {
  const tool = toolProblem(p, seen.tools);
  const allowed = [p.widget, ...(p.alsoWidgets ?? [])];
  // No screen at all is fine only where no screen is expected.
  const screen = seen.screens.length ? seen.screens.every((s) => allowed.includes(s)) && (p.widget === null || seen.screens.some((s) => allowed.includes(s))) : allowed.includes(null);
  const why = [tool, screen ? "" : `showed ${seen.screens.join(", ") || "no screen"}`, seen.right ? "" : "the answer wasn't right"].filter(Boolean).join("; ");
  return { tool: !tool, screen, right: seen.right, pass: !why, why };
}

/** Why the calls are wrong, or "". Reading something extra is fine; changing something extra never is. */
function toolProblem(p: EvalPrompt, tools: string[]): string {
  const fine = [p.expect.tool, p.then, ...(p.alsoFine ?? [])].filter((t) => t != null);
  const stray = tools.find((t) => CHANGES_DATA.has(t) && !fine.includes(t));
  if (stray) return `also called ${stray}, which changes data`;
  if (!tools.length) return p.orNone || p.expect.tool === null ? "" : "called no tool";
  // The work isn't done by the lookup that comes before it.
  if (p.then && CHANGES_DATA.has(p.then)) return tools.includes(p.then) ? "" : `never called ${p.then}`;
  return tools.some((t) => fine.includes(t)) ? "" : `called ${[...new Set(tools)].join(", ")}`;
}

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll(/\s*\n\s*/g, " ");
const code = (names: (string | null | undefined)[]) => [...new Set(names)].filter((n) => n !== undefined).map((n) => (n === null ? "none" : `\`${n}\``)).join(" or ");

/** The tables for NOTES.md. Prompts without a result stay empty, so a half-finished run never looks complete. */
export function resultsTables(prompts: EvalPrompt[], results: Results): string {
  const apps = Object.keys(APPS) as App[];
  const summary = apps.map((app) => {
    const done = prompts.flatMap((p) => (results[app]?.[p.id] ? [score(p, results[app][p.id]!)] : []));
    const count = (key: "tool" | "screen" | "right" | "pass") => (done.length ? `${done.filter((s) => s[key]).length} of ${done.length}` : "");
    return `| ${APPS[app]} | ${done.length} of ${prompts.length} | ${count("tool")} | ${count("screen")} | ${count("right")} | ${count("pass")} |`;
  });
  const result = (p: EvalPrompt, app: App) => {
    const seen = results[app]?.[p.id];
    if (!seen) return "";
    const s = score(p, seen);
    return cell([s.pass ? "pass" : `**fail**: ${s.why}`, seen.note].filter(Boolean).join(". "));
  };
  return [
    "| App | Prompts run | Right tool | Right screen | Right answer | All three |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary,
    "",
    "| # | Who | Prompt | Expected tool | Expected screen | claude.ai | Claude Desktop | ChatGPT |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...prompts.map((p) => {
      const tool = p.then ? `\`${p.expect.tool}\`, then \`${p.then}\`` : code([p.expect.tool]);
      return `| ${p.id} | ${p.who} | ${cell(p.prompt)} | ${tool} | ${code([p.widget])} | ${apps.map((a) => result(p, a)).join(" | ")} |`;
    }),
  ].join("\n");
}

const START = "<!-- eval:start -->";
const END = "<!-- eval:end -->";

/** Puts the tables between the two markers of NOTES.md and leaves every other line alone. */
export function intoNotes(notes: string, tables: string): string {
  const from = notes.indexOf(START);
  const to = notes.indexOf(END);
  if (from < 0 || to < from) throw new Error(`NOTES.md needs the lines ${START} and ${END}, in this order.`);
  return `${notes.slice(0, from + START.length)}\n${tables}\n${notes.slice(to)}`;
}
