import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { supportsTasks } from "../tasks";

/**
 * Two tools start the yearly sales report, one for each kind of app:
 * - generate_sales_report, for an app that supports the MCP Tasks extension:
 *   the finished report comes back by itself;
 * - start_sales_report, the fallback for every other app: it returns a report
 *   ID to follow with get_report_status.
 *
 * The model can't know which kind of app it is in, so it can't choose. The
 * server can: the app says what it supports on every request. So each app is
 * shown only its own tool. An app that says nothing gets the fallback.
 *
 * This only changes what is LISTED. Both tools stay callable, so an app with
 * an older list still works, and generate_sales_report checks for itself
 * before it returns a task. Every check (scope, role, company) stays in the
 * tools. The list isn't cached for others: the SDK marks it private.
 *
 * Call it before the first tool is registered: that is when the SDK sets the
 * handler this wraps.
 */
export function showOneReportTool(server: McpServer): void {
  type ListTools = (request: unknown, call: ServerContext) => { tools: { name: string }[] } | Promise<{ tools: { name: string }[] }>;
  const set = server.server.setRequestHandler.bind(server.server) as unknown as (method: string, ...rest: unknown[]) => void;
  const wrapping = (method: string, ...rest: unknown[]) => {
    if (method !== "tools/list") return set(method, ...rest);
    const list = rest[0] as ListTools;
    set(method, async (request: unknown, call: ServerContext) => {
      const result = await list(request, call);
      const other = supportsTasks(call) ? "start_sales_report" : "generate_sales_report";
      return { ...result, tools: result.tools.filter((t) => t.name !== other) };
    });
  };
  server.server.setRequestHandler = wrapping as unknown as typeof server.server.setRequestHandler;
}
