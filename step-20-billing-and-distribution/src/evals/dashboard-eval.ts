/**
 * Scoring step 19's evaluation (evals/dashboard-prompts.json), which a person
 * runs in Claude and ChatGPT. Pure: scripts/dashboard-eval.ts asks the
 * questions and saves the answers, and test/dashboard-eval.test.ts checks this.
 */
import { judge } from "./tool-choice.ts";

export const APPS = { claude: "Claude", chatgpt: "ChatGPT" } as const;
export type App = keyof typeof APPS;

/** The widget that each tool opens. A widget can't appear unless its tool was called. */
export const WIDGET_OF: Record<string, string> = {
  show_dashboard: "dashboard",
  get_sales_summary: "sales-chart",
  list_orders: "orders-table",
  answer_business_question: "answer-table",
  open_order_form: "order-form",
  view_draft: "draft-summary",
  get_import_status: "import-status",
  start_sales_report: "task-status",
  generate_sales_report: "task-status",
  get_report_status: "task-status",
  get_my_plan: "plan-usage",
};

/** The widgets that these calls could have opened, each once. */
export const possibleWidgets = (tools: string[]): string[] => [...new Set(tools.flatMap((t) => WIDGET_OF[t] ?? []))];

export interface DashboardPrompt {
  id: number;
  prompt: string;
  /** args are for the person to compare with the call in the chat. The score doesn't include them. */
  expect: { tool: string | null; args?: Record<string, unknown> };
  /** Tools that answer the question just as well. Other reads never fail a prompt, but don't pass it either. */
  alsoFine?: string[];
  /** true: answering without a tool is right too. */
  orNone?: boolean;
  /** null = no widget. */
  widget: string | null;
  alsoWidgets?: (string | null)[];
  /** Fine beside the right widget, never instead of it (the review skill may look closer with these). */
  extraWidgets?: string[];
  /** What the answer must say or show, checked by the person. */
  right: string;
}

/** What the person saw for one prompt in one app. */
export interface Seen {
  /** Every Stockroom tool that was called, in order. Empty: none. */
  tools: string[];
  widgets: string[];
  /** false: the widgets that were written down don't fit the calls in the log, so somebody has to look at the chat again. */
  checked: boolean;
  /** The answer fits `right`. */
  right: boolean;
  note: string;
  on: string;
}

export type Results = Partial<Record<App, Record<string, Seen>>>;

export interface Score {
  tool: boolean;
  /** null: not checked yet. */
  widget: boolean | null;
  right: boolean;
  /** All three. null while the widget isn't checked and nothing else failed. */
  pass: boolean | null;
  why: string;
}

export function score(p: DashboardPrompt, seen: Seen, changesData: ReadonlySet<string>): Score {
  const tool = judgeTools(p, seen.tools, changesData);
  const allowed = [p.widget, ...(p.alsoWidgets ?? [])];
  const extra = p.extraWidgets ?? [];
  // Each widget that appeared must be a right one: an extra, wrong one fails too.
  const widget = !seen.checked ? null : seen.widgets.length ? seen.widgets.some((w) => allowed.includes(w)) && seen.widgets.every((w) => allowed.includes(w) || extra.includes(w)) : allowed.includes(null);
  const why = [tool.why, widget !== false ? "" : `showed ${seen.widgets.join(", ") || "no widget"}`, seen.right ? "" : "the answer wasn't right"].filter(Boolean).join("; ");
  return { tool: tool.pass, widget, right: seen.right, pass: tool.pass && seen.right ? widget : false, why };
}

function judgeTools(p: DashboardPrompt, tools: string[], changesData: ReadonlySet<string>) {
  if (!tools.length && p.orNone) return { pass: true, why: "" };
  const fine = [p.expect.tool, ...(p.alsoFine ?? [])].filter((t) => t !== null);
  const known = new Set([...tools, ...fine].filter((t) => !changesData.has(t)));
  // The same rules as the 30-prompt eval, without the arguments. A prompt that needs no tool may still allow one.
  const verdict = judge({ ...p, who: "manager", expect: { tool: p.expect.tool ?? fine[0] ?? null }, alsoFine: fine }, tools.map((name) => ({ name, input: {} })), known);
  return verdict;
}

const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll(/\s*\n\s*/g, " ");
const code = (names: (string | null)[]) => names.map((n) => (n === null ? "none" : `\`${n}\``)).join(" or ");

/** The results page. Prompts without a result stay empty, so a half-finished run never looks complete. */
export function resultsPage(prompts: DashboardPrompt[], results: Results, changesData: ReadonlySet<string>): string {
  const apps = Object.keys(APPS) as App[];
  const summary = apps.map((app) => {
    const done = prompts.flatMap((p) => (results[app]?.[p.id] ? [score(p, results[app][p.id], changesData)] : []));
    const count = (key: "tool" | "widget" | "right" | "pass") => {
      const known = done.filter((s) => s[key] !== null);
      return known.length ? `${known.filter((s) => s[key]).length} of ${known.length}` : "";
    };
    return `| ${APPS[app]} | ${done.length} of ${prompts.length} | ${count("tool")} | ${count("widget")} | ${count("right")} | ${count("pass")} |`;
  });
  const result = (p: DashboardPrompt, app: App) => {
    const seen = results[app]?.[p.id];
    if (!seen) return "";
    const s = score(p, seen, changesData);
    return cell([s.pass ? "pass" : s.pass === null ? "widget not checked yet" : `**fail**: ${s.why}`, seen.note].filter(Boolean).join(". "));
  };
  return [
    "# Dashboard evaluation: results",
    "",
    "Written by `npm run eval:dashboard` from `evals/dashboard-results.json`. Don't edit this page by hand. A person ran each prompt in a new chat, and said which widget appeared and whether the answer was right. The tools come from the server's own log.",
    "",
    "| App | Prompts run | Right tool | Right widget | Right answer | All three |",
    "| --- | --- | --- | --- | --- | --- |",
    ...summary,
    "",
    "| # | Prompt | Expected tool | Expected widget | Right when | Claude | ChatGPT |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...prompts.map((p) => {
      const tools = [p.expect.tool, ...(p.alsoFine ?? []), ...(p.orNone && p.expect.tool !== null ? [null] : [])];
      return `| ${p.id} | ${cell(p.prompt)} | ${code(tools)} | ${code([p.widget, ...(p.alsoWidgets ?? [])])} | ${cell(p.right)} | ${result(p, "claude")} | ${result(p, "chatgpt")} |`;
    }),
    "",
  ].join("\n");
}
