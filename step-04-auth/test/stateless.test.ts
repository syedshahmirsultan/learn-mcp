import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { testToken } from "./rpc";

// Clients speak one of two protocol "eras", and the handler serves both:
// - modern: the stateless 2026-07-28 protocol. No initialize handshake and no
//   session; every request carries the standard headers and its protocol
//   version and client capabilities in _meta.
// - legacy: older clients (2025-06-18 and before) that the handler still
//   answers statelessly, one transport per request.
type Era = "modern" | "legacy";

function buildRequest(era: Era, id: number, tool: string, args: object, token: string): RequestInit {
  const params =
    era === "modern"
      ? {
          name: tool,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "stateless-test", version: "1.0.0" },
          },
        }
      : { name: tool, arguments: args };

  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": era === "modern" ? "2026-07-28" : "2025-06-18",
  };
  if (era === "modern") {
    headers["Mcp-Method"] = "tools/call";
    headers["Mcp-Name"] = tool;
  }

  return {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params }),
  };
}

// Sends one tools/call through the Worker's own fetch handler, exactly as a
// remote MCP client would over Streamable HTTP.
async function callTool(era: Era, id: number, tool: string, args: object): Promise<any> {
  const response = await exports.default.fetch(
    "http://example.com/mcp",
    buildRequest(era, id, tool, args, await testToken()),
  );
  expect(response.status).toBe(200);

  // The handler answers as plain JSON or as a one-event SSE stream.
  const body = await response.text();
  const json = body.trimStart().startsWith("{")
    ? body
    : body
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("");
  return JSON.parse(json);
}

describe.each<Era>(["modern", "legacy"])("stateless /mcp handler (%s clients)", (era) => {
  it("keeps 20 concurrent create_note calls apart, and stores them in KV", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `${era} note ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker isolate.
    const results = await Promise.all(
      titles.map((title, i) => callTool(era, i + 1, "create_note", { title, body: `Body of ${title}` })),
    );

    // Each response must answer its own request id with its own note.
    results.forEach((result, i) => {
      expect(result).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: { structuredContent: { title: titles[i], body: `Body of ${titles[i]}` } },
      });
    });

    // A later request (possibly another copy of the Worker in production)
    // reads the same notes back from KV, not from memory.
    const ids: string[] = results.map((r) => r.result.structuredContent.id);
    const got = await callTool(era, 100, "get_note", { id: ids[4] });
    expect(got.result.structuredContent.title).toBe(titles[4]);

    const listed = await callTool(era, 101, "list_notes", { limit: 50 });
    const listedIds = listed.result.structuredContent.notes.map((n: { id: string }) => n.id);
    expect(listedIds).toEqual(expect.arrayContaining(ids));
  }, 20_000); // 20 concurrent calls plus reads; a cold start on Windows can pass 5s.

  it("deletes a note, then reports it as missing with a recoverable error", async () => {
    const created = await callTool(era, 1, "create_note", { title: "Temp", body: "Delete me" });
    const id = created.result.structuredContent.id;

    const deleted = await callTool(era, 2, "delete_note", { id });
    expect(deleted.result.structuredContent).toEqual({ id, deleted: true });

    const missing = await callTool(era, 3, "get_note", { id });
    expect(missing.result.isError).toBe(true);
    expect(missing.result.content[0].text).toContain("list_notes");
  });

  it("answers bad input with a recoverable error instead of throwing", async () => {
    const cases: [string, object, string][] = [
      ["get_note", { id: "Shopping list" }, "Call list_notes to find the ID"],
      ["create_note", { title: "", body: "x" }, "give the note a short title"],
      ["create_note", { title: "t".repeat(121), body: "x" }, "put the rest in the body"],
      ["list_notes", { limit: 500, order: "random" }, 'must be "newest" or "oldest"'],
      ["delete_note", { id: crypto.randomUUID() }, "nothing was deleted"],
    ];
    for (const [i, [tool, args, hint]] of cases.entries()) {
      const res = await callTool(era, i + 1, tool, args);
      // A tool result with isError, never a JSON-RPC error or a crash.
      expect(res.error).toBeUndefined();
      expect(res.result.isError).toBe(true);
      expect(res.result.content[0].text).toContain(hint);
    }
  });
});
