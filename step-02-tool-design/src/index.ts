import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Created ONCE, when the Worker starts. We pass the factory, not a server:
 * the handler calls createServer() for every request it answers, so no
 * request ever shares an McpServer (or its state) with another.
 */
const mcpHandler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  // Cloudflare's docs say not to export the handler itself as the default
  // export, so we wrap it in an ordinary fetch handler.
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
