import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { signUpTestUser } from "./auth";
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
async function callTool(era: Era, id: number, tool: string, args: object, token?: string): Promise<any> {
  const response = await exports.default.fetch(
    "http://example.com/mcp",
    buildRequest(era, id, tool, args, token ?? (await testToken())),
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
  it("keeps 20 concurrent calls apart: each response answers its own request", async () => {
    // Two people of two companies, in turn: an answer given to the wrong request shows at once.
    const people = await Promise.all([signUpTestUser(`Even ${era}`), signUpTestUser(`Odd ${era}`)]);
    const callers = Array.from({ length: 20 }, (_, i) => people[i % 2]);
    const responses = await Promise.all(callers.map((who, i) => callTool(era, i + 1, "whoami", {}, who.token)));
    responses.forEach((res, i) => {
      expect(res.id).toBe(i + 1);
      expect(res.result.structuredContent).toMatchObject({ userId: callers[i].userId, orgId: callers[i].orgId });
    });
  });

  it("answers bad input with a recoverable error instead of throwing", async () => {
    const cases: [string, object, string][] = [
      ["update_company_settings", { currency: "SELECT 1" }, "currency"],
      ["update_company_settings", { timeZone: "Nowhere/Land" }, "timeZone must be an IANA time zone name"],
      ["invite_member", { email: "nobody" }, "email must be an email address"],
      ["upgrade_plan", { plan: "gold" }, "plan must be pro or team"],
      ["whoami", { user_id: "someone" }, "user_id"],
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
