import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Clients speak one of two protocol "eras", and the handler serves both:
// - modern: the stateless 2026-07-28 protocol. No initialize handshake and no
//   session; every request carries the standard headers and its protocol
//   version and client capabilities in _meta.
// - legacy: older clients (2025-06-18 and before) that the handler still
//   answers statelessly, one transport per request.
type Era = "modern" | "legacy";

function buildRequest(era: Era, id: number, name: string): RequestInit {
  const params =
    era === "modern"
      ? {
          name: "greet",
          arguments: { name },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "stateless-test", version: "1.0.0" },
          },
        }
      : { name: "greet", arguments: { name } };

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": era === "modern" ? "2026-07-28" : "2025-06-18",
  };
  if (era === "modern") {
    headers["Mcp-Method"] = "tools/call";
    headers["Mcp-Name"] = "greet";
  }

  return {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params }),
  };
}

// Sends one tools/call to greet through the Worker's own fetch handler,
// exactly as a remote MCP client would over Streamable HTTP.
async function callGreet(era: Era, id: number, name: string): Promise<unknown> {
  const response = await exports.default.fetch(
    "http://example.com/mcp",
    buildRequest(era, id, name),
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
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person ${i + 1}`);

    // Fire all 20 at once, so they overlap inside the same Worker isolate.
    const results = await Promise.all(names.map((name, i) => callGreet(era, i + 1, name)));

    results.forEach((result, i) => {
      // Each response must answer its own request id with its own name,
      // never another request's.
      expect(result).toMatchObject({
        jsonrpc: "2.0",
        id: i + 1,
        result: {
          structuredContent: { greeting: `Hello, ${names[i]}! Welcome to Stockroom.` },
        },
      });
    });
  });
});
