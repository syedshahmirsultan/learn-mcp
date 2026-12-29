/**
 * npm run evals            both parts
 * npm run evals -- choice  part 1 only
 * npm run evals -- live    part 2 only
 * npm run evals:gate       both parts, as CI runs them before a release (below)
 *
 * Part 1, choice only: reads the tool definitions from the staging server's
 * tools/list, sends Claude each of the 30 prompts (evals/prompts.json) with
 * them, and checks which tool and arguments it picks. Nothing is run.
 *
 * Part 2, live: the prompts marked `live`, with the staging server attached
 * through the Claude API's MCP connector, which really runs the tools. Only
 * read-only tools are switched on, and the token must not allow writes. The
 * connector returns no widgets: check those by hand (evals/manual-pass.md).
 *
 * It needs three values in .dev.vars, which is git-ignored:
 *   ANTHROPIC_API_KEY   from platform.claude.com; each run costs a little
 *   STAGING_MCP_URL     https://.../mcp
 *   STAGING_MCP_TOKEN   an access token with the scope sales:read only, from
 *                       the MCP Inspector's Quick OAuth Flow. It lasts an hour.
 * The results go to evals/results.md. EVAL_MODEL picks another model.
 *
 * The gate always asks the staging server in environments.ts, and signs in by
 * itself (scripts/sign-in.ts) as the test user in EVAL_USER_EMAIL and
 * EVAL_USER_PASSWORD. It fails when the pass rate is below the baseline in
 * evals/tool-choice-baseline.json, or when there is nothing to compare with.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { deployedEnvironment } from "../environments.ts";
import { drops, type Score, type Scores } from "../src/evals/pass-rate.ts";
import { judge, type Call, type EvalPrompt, type Verdict } from "../src/evals/tool-choice.ts";
import { signInAsTestUser } from "./sign-in.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const model = process.env.EVAL_MODEL ?? "claude-opus-5-6";
const gate = process.argv.includes("--gate");
const part = gate ? "both" : (process.argv[2] ?? "both");
if (!["both", "choice", "live"].includes(part)) stop(`Unknown part "${part}". Use choice, live, or nothing for both.`);

const need = (name: string) => process.env[name] || stop(`${name} is not set (see the top of scripts/evals.ts). Without API credits, do the manual pass: evals/manual-pass.md.`);
const apiKey = need("ANTHROPIC_API_KEY");
const staging = deployedEnvironment("staging").url;
const url = gate ? `${staging}/mcp` : need("STAGING_MCP_URL");
const token = gate ? await signInAsTestUser(staging, { email: need("EVAL_USER_EMAIL"), password: need("EVAL_USER_PASSWORD") }) : need("STAGING_MCP_TOKEN");

// The second lock on part 2: even a tool wrongly marked read-only can't write with this token.
const extra = scopesOf(token).filter((s) => ["sales:write", "company:admin", "events:subscribe"].includes(s));
if (extra.length) stop(`STAGING_MCP_TOKEN also allows ${extra.join(", ")}. Sign in again and allow sales:read only.`);

const prompts = (JSON.parse(await readFile(join(root, "evals", "prompts.json"), "utf8")) as { prompts: EvalPrompt[] }).prompts;
const tools = await listTools();
const readOnly = new Set(tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name));

const client = new Anthropic({ apiKey });
const system = `You are a helpful assistant in a chat app. The user is signed in to Stockroom, their company's sales system, and you have its tools. Today is ${new Date().toISOString().slice(0, 10)}.`;
const spent = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

interface Row extends Verdict {
  prompt: EvalPrompt;
  calls: Call[];
}
const sections: string[] = [];
let failed = 0;
const scores: Scores = { model, choice: null, live: null };

if (part !== "live") {
  const definitions: Anthropic.Tool[] = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  // The same tools and system text come first in every request, so they are cached after the first one.
  scores.choice = report("Part 1: which tool does the model choose?", await inTurn(prompts, async (p) => {
    const message = await client.messages.create({
      model,
      max_tokens: 16_000,
      output_config: { effort: "medium" },
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      tools: definitions,
      messages: [{ role: "user", content: p.prompt }],
    });
    count(message.usage);
    const calls = message.content.filter((b) => b.type === "tool_use").map((b) => ({ name: b.name, input: b.input }));
    return { calls, ...(unfinished(message.stop_reason) ?? judge(p, calls, readOnly)) };
  }));
}

if (part !== "choice") {
  scores.live = report("Part 2: read-only prompts, really run through the MCP connector", await inTurn(prompts.filter((p) => p.live), async (p) => {
    const message = await client.beta.messages.create({
      model,
      max_tokens: 16_000,
      output_config: { effort: "medium" },
      betas: ["mcp-client-2025-11-20"],
      system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
      mcp_servers: [{ type: "url", url, name: "stockroom", authorization_token: token }],
      tools: [
        {
          type: "mcp_toolset",
          mcp_server_name: "stockroom",
          // Off unless named, so a tool added later is off too.
          default_config: { enabled: false },
          configs: Object.fromEntries([...readOnly].map((name) => [name, { enabled: true }])),
        },
      ],
      messages: [{ role: "user", content: p.prompt }],
    });
    count(message.usage);
    const calls = message.content.filter((b) => b.type === "mcp_tool_use").map((b) => ({ name: b.name, input: b.input }));
    const broken = message.content.some((b) => b.type === "mcp_tool_result" && b.is_error);
    const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const verdict = unfinished(message.stop_reason) ?? judge(p, calls, readOnly);
    if (verdict.pass && broken) return { calls, pass: false, why: "a tool call returned an error" };
    if (verdict.pass && p.answer && !text.includes(p.answer)) return { calls, pass: false, why: `the answer doesn't mention ${p.answer}` };
    return { calls, ...verdict };
  }));
}

const usage = `${spent.input} input, ${spent.cacheWrite} cache-write, ${spent.cacheRead} cache-read and ${spent.output} output tokens`;
await writeFile(
  join(root, "evals", "results.md"),
  `# Tool-choice eval: results\n\nWritten by \`npm run evals\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, with \`${model}\` and ${tools.length} tools. It used ${usage}.\n\n${sections.join("\n")}`,
);
console.log(`\nUsed ${usage}.\nThe table is in evals/results.md.`);
if (gate) {
  const baseline = JSON.parse(await readFile(join(root, "evals", "tool-choice-baseline.json"), "utf8")) as Scores;
  const reasons = drops(baseline, scores);
  console.log(`\nThis run's scores: ${JSON.stringify(scores)}`);
  console.log(reasons.length ? `RELEASE BLOCKED:\n${reasons.map((r) => `  - ${r}`).join("\n")}` : "The pass rate hasn't dropped, so the release may go on.");
  if (reasons.length) process.exitCode = 1;
} else if (failed) process.exitCode = 1;

/** One at a time: the first request fills the cache for the rest, and the server's rate limit is per user. */
async function inTurn(list: EvalPrompt[], ask: (p: EvalPrompt) => Promise<Omit<Row, "prompt">>): Promise<Row[]> {
  const rows: Row[] = [];
  for (const prompt of list) {
    const row = { prompt, ...(await ask(prompt)) };
    console.log(`${row.pass ? "pass" : "FAIL"}  ${prompt.id}. ${prompt.prompt.split("\n")[0]}${row.why && `  (${row.why})`}`);
    rows.push(row);
  }
  return rows;
}

function report(title: string, rows: Row[]): Score {
  const passed = rows.filter((r) => r.pass).length;
  failed += rows.length - passed;
  // A | or a line break would break the table.
  const cell = (text: string) => text.replaceAll("|", "\\|").replaceAll("\n", " ");
  const call = (c: Call) => `${c.name} ${JSON.stringify(c.input)}`.slice(0, 160);
  sections.push(
    `## ${title}\n\n${passed} of ${rows.length} passed.\n`,
    "| # | Prompt | Expected | What the model called | Result |\n| --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.prompt.id} | ${cell(r.prompt.prompt)} | ${r.prompt.expect.tool ?? "no tool"} | ${cell(r.calls.map(call).join("; ") || "no tool")} | ${r.pass ? "pass" : `**fail**: ${cell(r.why)}`} |`),
    "",
  );
  return { passed, of: rows.length };
}

/** A turn that was refused or cut off says nothing about the tools, so it can't pass. */
function unfinished(reason: string | null): Verdict | null {
  return reason === "end_turn" || reason === "tool_use" ? null : { pass: false, why: `stopped early (${reason})` };
}

function count(u: { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number | null; cache_read_input_tokens: number | null }): void {
  spent.input += u.input_tokens;
  spent.output += u.output_tokens;
  spent.cacheWrite += u.cache_creation_input_tokens ?? 0;
  spent.cacheRead += u.cache_read_input_tokens ?? 0;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Anthropic.Tool.InputSchema;
  annotations?: { readOnlyHint?: boolean };
}

/** tools/list, as any MCP client asks for it. */
async function listTools(): Promise<McpTool[]> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-evals", version: "1.0.0" },
        },
      },
    }),
  });
  if (response.status === 401) stop("The staging server refused STAGING_MCP_TOKEN. It lasts an hour: get a new one.");
  if (!response.ok) stop(`tools/list answered HTTP ${response.status}.`);
  const body = await response.text();
  // Plain JSON, or one server-sent event.
  const json = body.trimStart().startsWith("{") ? body : body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("");
  const { result, error } = JSON.parse(json) as { result?: { tools: McpTool[]; nextCursor?: string }; error?: { message: string } };
  if (!result) stop(`tools/list failed: ${error?.message}`);
  if (result.nextCursor) stop("tools/list has a second page, which this script doesn't read.");
  return result.tools;
}

/** The scopes in the token. Only to stop a mistake early: the server is what checks the token. */
function scopesOf(jwt: string): string[] {
  try {
    const { scope } = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString()) as { scope?: string };
    if (typeof scope === "string") return scope.split(" ");
  } catch {
    // Not a JWT: refused below.
  }
  return stop("STAGING_MCP_TOKEN isn't an access token from this server.");
}

function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
