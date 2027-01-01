/**
 * npm run oracle                 against staging, before a release
 * npm run oracle -- production   against production
 *
 * Level 4 (docs/agentic-app-verification.md): asks the deployed server each
 * question in verification/oracle-cases.json over MCP, as test user A or B,
 * and compares the structured result with the oracle's answer.
 *
 * You sign in yourself: the script opens the server's own sign-in page twice,
 * once for each test user, and gets a read-only token (inventory:read) that lasts
 * an hour. The tokens stay in memory: they are never printed or saved.
 * It calls read-only tools and changes no business data. (Each run adds one app
 * registration to the sign-in database, as any new MCP app does.)
 * The results go to verification/oracle-results.md.
 */
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deployedEnvironment } from "../environments.ts";
import { mismatches } from "../src/evals/oracle-check.ts";

type UserName = "A" | "B";
interface Case {
  id: number;
  as: UserName;
  question: string;
  tool: string;
  args: Record<string, unknown>;
  /** The oracle's answer: the fields of the structured result it names. */
  expect?: unknown;
  /** Instead of an answer: the server must refuse the call. */
  refused?: true;
  /** Also: these arguments must give exactly the same result (something that doesn't exist). */
  sameAs?: Record<string, unknown>;
}
interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: { type: string; text?: string }[];
}

const file = (name: string) => join(dirname(fileURLToPath(import.meta.url)), "..", "verification", name);
const oracle = JSON.parse(await readFile(file("oracle-cases.json"), "utf8")) as {
  users: Record<string, Record<UserName, { orgId: string }>>;
  cases: Case[];
};

if (!oracle.cases.length) stop("verification/oracle-cases.json has no cases yet. The owner chooses them and works out the answers (verification/oracle.md).");

const listener = createServer();
await new Promise<void>((ready) => listener.listen(0, "127.0.0.1", ready));
const redirectUri = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/callback`;

// Where to sign in: the server says so itself (OAuth discovery).
const target = process.argv[2] ?? "staging";
const server = `${deployedEnvironment(target).url}/mcp`;
const users = oracle.users[target]!;
if (!users.A.orgId || !users.B.orgId) stop(`Put the IDs of ${target}'s two test companies in verification/oracle-cases.json first (the whoami tool shows them).`);
const origin = new URL(server).origin;
const resource = await getJson<{ authorization_servers: string[] }>(`${origin}/.well-known/oauth-protected-resource/mcp`);
const issuer = new URL(resource.authorization_servers[0]!);
const endpoints = await getJson<{ authorization_endpoint: string; token_endpoint: string; registration_endpoint: string }>(
  `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`,
);
const { client_id: clientId } = await getJson<{ client_id: string }>(endpoints.registration_endpoint, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    client_name: "Stockroom oracle check",
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
    scope: "inventory:read",
  }),
});

const tokens = {} as Record<UserName, string>;
for (const name of ["A", "B"] as const) {
  tokens[name] = await signIn(name);
  // The oracle is about one company each, so a mix-up must stop the run.
  const who = (await callTool(tokens[name], "whoami", {})).structuredContent as { orgId?: string } | undefined;
  if (who?.orgId !== users[name].orgId) {
    stop(`You signed in to company ${who?.orgId?.slice(0, 4)}..., but test user ${name} belongs to ${users[name].orgId.slice(0, 4)}.... Run it again and sign in as the other user.`);
  }
  console.log(`Signed in as test user ${name}.`);
}
listener.close();

const rows: string[] = [];
let failed = 0;
for (const c of oracle.cases) {
  const result = await callTool(tokens[c.as], c.tool, withCompanies(c.args));
  const problems: string[] = [];
  if (c.refused) {
    if (!result.isError) problems.push("expected a refusal, got an answer");
  } else if (result.isError) {
    problems.push(`the tool answered with an error: ${textOf(result)}`);
  } else {
    problems.push(...mismatches(c.expect, result.structuredContent));
  }
  if (c.sameAs) {
    const other = await callTool(tokens[c.as], c.tool, c.sameAs);
    if (JSON.stringify(other) !== JSON.stringify(result)) problems.push("the answer differs from the one for something that doesn't exist");
  }
  if (problems.length) failed++;
  console.log(`${problems.length ? "MISMATCH" : "match   "}  case ${c.id} (${c.as}): ${c.question}${problems.map((p) => `\n            ${p}`).join("")}`);
  rows.push(`| ${c.id} | ${c.as} | ${c.question} | \`${c.tool}\` | ${c.refused ? "a refusal" : cell(c.expect)} | ${problems.length ? `**mismatch**: ${problems.map(clean).join("; ")}` : "match"} |`);
}

const summary = `${oracle.cases.length - failed} of ${oracle.cases.length} cases match the oracle.`;
await writeFile(
  file("oracle-results.md"),
  `# Oracle results\n\nWritten by \`npm run oracle\` on ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC, against ${server}\n\n**${summary}**\n\n| Case | User | Question | Tool | Oracle | Result |\n| --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`,
);
console.log(`\n${summary} Saved in verification/oracle-results.md`);
process.exit(failed ? 1 : 0);

/** "$A" and "$B" in a case's arguments stand for the two companies' IDs, which differ in each environment. */
function withCompanies(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v === "$A" ? users.A.orgId : v === "$B" ? users.B.orgId : v]));
}

/** One OAuth sign-in with PKCE. The person signs in on the server's own page. */
async function signIn(name: UserName): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(16).toString("base64url");
  const url = new URL(endpoints.authorization_endpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "inventory:read",
    resource: server,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    // Ask for the account every time, or user B would silently be user A.
    prompt: "login",
  }).toString();

  const code = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Nobody signed in within 10 minutes.")), 600_000);
    const onRequest = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => {
      const answer = new URL(req.url ?? "/", redirectUri);
      // Only the answer to THIS sign-in counts.
      if (answer.pathname !== "/callback" || answer.searchParams.get("state") !== state) return void res.writeHead(404).end();
      clearTimeout(timer);
      listener.off("request", onRequest);
      const value = answer.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/plain", Connection: "close" }).end(value ? `Test user ${name} is signed in. You can close this tab.` : "Sign-in was refused.");
      if (value) resolve(value);
      else reject(new Error(`Sign-in was refused: ${answer.searchParams.get("error")}`));
    };
    listener.on("request", onRequest);
  });
  console.log(`\nSign in as TEST USER ${name}. If the page doesn't open, open this link yourself:\n${url}\n`);
  openInBrowser(url.toString());

  const token = await getJson<{ access_token: string }>(endpoints.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: await code.catch((err: Error) => stop(err.message)),
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: server,
    }),
  });
  return token.access_token;
}

async function callTool(token: string, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const response = await fetch(server, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "stockroom-oracle", version: "1.0.0" },
        },
      },
    }),
  });
  const body = await response.text();
  // Plain JSON, or one server-sent event.
  const json = body.trimStart().startsWith("{") ? body : body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).join("");
  let answer: { result?: ToolResult; error?: { message: string } };
  try {
    answer = JSON.parse(json);
  } catch {
    return stop(`${name} answered HTTP ${response.status} with no result.`);
  }
  // Input the schema doesn't allow comes back as a protocol error: a refusal too.
  if (answer.error) return { isError: true, content: [{ type: "text", text: answer.error.message }] };
  return answer.result ?? stop(`${name} answered HTTP ${response.status} with no result.`);
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) stop(`${new URL(url).pathname} answered HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
  return (await response.json()) as T;
}

function openInBrowser(url: string) {
  // No shell, so nothing in the address can run as a command.
  const [command, args] = process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  spawn(command as string, args as string[], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

function textOf(result: ToolResult): string {
  return (result.content ?? []).map((c) => c.text ?? "").join(" ").slice(0, 200);
}
function clean(text: string): string {
  return text.replace(/\|/g, "/").replace(/\s+/g, " ");
}
function cell(value: unknown): string {
  return `\`${clean(JSON.stringify(value))}\``;
}
function stop(message: string): never {
  console.error(message);
  process.exit(1);
}
