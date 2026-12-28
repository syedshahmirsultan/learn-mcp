import { exports } from "cloudflare:workers";
import { signUpTestUser } from "./auth";

// Helpers for modern (2026-07-28) JSON-RPC calls through the Worker's own
// fetch handler, exactly as a remote MCP client sends them.

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "resources-test", version: "1.0.0" },
};

// One signed-in test user per test file, created on first use.
let tokenPromise: Promise<string> | undefined;
export const testToken = () => (tokenPromise ??= signUpTestUser().then((u) => u.token));

export async function request(id: number, method: string, params: object, name?: string, token?: string, clientCapabilities: object = {}): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token ?? (await testToken())}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name) headers["Mcp-Name"] = name;
  return exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { ...META, "io.modelcontextprotocol/clientCapabilities": clientCapabilities } } }),
  });
}

// The handler answers as plain JSON or as a one-event SSE stream.
export async function rpc(id: number, method: string, params: object, name?: string, token?: string, clientCapabilities?: object): Promise<any> {
  const body = await (await request(id, method, params, name, token, clientCapabilities)).text();
  const json = body.trimStart().startsWith("{")
    ? body
    : body
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("");
  return JSON.parse(json);
}

/** What an app that supports the MCP Tasks extension says about itself. */
export const TASKS = { extensions: { "io.modelcontextprotocol/tasks": {} } };

/**
 * EVERY tool the server has. An app sees one of the two report tools
 * (src/tools/one-report-tool.ts), so this puts together the lists for an app
 * with Tasks and one without. Checks that must cover all tools use this.
 */
export async function everyTool(token?: string): Promise<{ tools: any[] }> {
  const lists = await Promise.all([{}, TASKS].map((c) => rpc(1, "tools/list", {}, undefined, token, c)));
  return { tools: [...new Map(lists.flatMap((l) => l.result.tools).map((t: { name: string }) => [t.name, t])).values()] };
}

/** The same, saying yes when the tool asks for a confirmation (the two-call fallback). */
export async function callConfirmed(name: string, args: object = {}, token?: string) {
  const first = await callTool(name, args, token);
  const confirmation_token = first.result?.structuredContent?.confirmation_token;
  return confirmation_token ? callTool(name, { ...args, confirmation_token }, token) : first;
}

/** Calls one tool as `token`'s user (the shared test user by default). */
export const callTool = (name: string, args: object = {}, token?: string) =>
  rpc(1, "tools/call", { name, arguments: args }, name, token);
