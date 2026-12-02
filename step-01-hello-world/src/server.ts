import { McpServer } from "@modelcontextprotocol/server";
import { registerGreet } from "./tools/greet";
import { registerGetTime } from "./tools/get-time";

/**
 * Builds a brand-new MCP server for ONE request.
 *
 * The handler in index.ts calls this factory on every request, so each
 * request gets its own McpServer with its own tools. Nothing here may be
 * stored in module scope: anything that must outlive a request belongs in a
 * store (KV, D1, Neon or a Durable Object), never in a Worker's memory.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  registerGreet(server);
  registerGetTime(server);

  return server;
}
