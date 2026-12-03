import { exports } from "cloudflare:workers";

// Helpers for modern (2026-07-28) JSON-RPC calls through the Worker's own
// fetch handler, exactly as a remote MCP client sends them.

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "resources-test", version: "1.0.0" },
};

export function request(id: number, method: string, params: object, name?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  if (name) headers["Mcp-Name"] = name;
  return exports.default.fetch("http://example.com/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: META } }),
  });
}

// The handler answers as plain JSON or as a one-event SSE stream.
export async function rpc(id: number, method: string, params: object, name?: string): Promise<any> {
  const body = await (await request(id, method, params, name)).text();
  const json = body.trimStart().startsWith("{")
    ? body
    : body
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).trim())
        .join("");
  return JSON.parse(json);
}

export async function createNote(title: string, body: string): Promise<string> {
  const res = await rpc(1, "tools/call", { name: "create_note", arguments: { title, body } }, "create_note");
  return res.result.structuredContent.id;
}
