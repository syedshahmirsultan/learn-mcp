import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Created ONCE, when the Worker starts. We pass a factory, not a server:
 * the handler calls it for every request it answers, so no request ever
 * shares an McpServer (or its state) with another.
 *
 * The handler also owns the notify controls. When a tool changes the notes,
 * it calls onNotesChanged, which publishes notifications/resources/list_changed
 * to every subscriptions/listen stream that is open on THIS handler, in THIS
 * Worker isolate, and asked for resourcesListChanged. Other isolates, and
 * clients with no open stream, never hear it; they see the change the next
 * time they call resources/list.
 */
const mcpHandler = createMcpHandler(
  () => createServer({ onNotesChanged: () => mcpHandler.notify.resourcesChanged() }),
  { route: "/mcp" },
);

export default {
  // Cloudflare's docs say not to export the handler itself as the default
  // export, so we wrap it in an ordinary fetch handler.
  fetch(request, env, ctx) {
    return mcpHandler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
