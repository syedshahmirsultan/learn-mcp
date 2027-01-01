import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { resultOfTool } from "../audit";
import type { TenantContext } from "../tenant/context";
import { currentCall, type CurrentCall } from "./current-call";
import { inSpan } from "./spans";

/**
 * ONE LOG LINE PER TOOL CALL, as JSON, so Workers Logs can filter, count and
 * draw it by field.
 *
 * It holds IDs, times and fixed words. It never takes the arguments, the
 * answer, an error's message, a name, an email or a token. The type below is
 * the whole list, so nothing else can slip in.
 *
 * The audit log (src/audit.ts) is the lasting record of who did what. This
 * line is for finding faults: it adds how long a call took and what kind of
 * error it met, and it also covers calls that never reached a tool.
 */
export type CallResult =
  | "ok"
  /** Nothing happened yet: the user was asked to confirm first. */
  | "asked"
  /** The person's role, or the app's permissions, don't allow it. */
  | "forbidden"
  | "rate_limited"
  /** The tool works, and said no: bad input, no such customer. */
  | "tool_error"
  /** The SERVER failed. This is the one to look into. */
  | "error";

export interface ToolCallLine {
  event: "tool_call";
  tool: string;
  user_id: string;
  org_id: string;
  request_id: string;
  /** Which connected app: its OAuth client ID. */
  client_id: string | null;
  duration_ms: number;
  result: CallResult;
  error_type: string | null;
}

export function logToolCall(ctx: TenantContext, tool: string, startedAt: number, result: CallResult, errorType: string | null = null): void {
  const line: ToolCallLine = {
    event: "tool_call",
    tool,
    user_id: ctx.userId,
    org_id: ctx.orgId,
    request_id: ctx.requestId,
    client_id: ctx.clientId?.slice(0, 300) || null,
    // A Worker's clock only moves when it waits for something, such as the database.
    duration_ms: Date.now() - startedAt,
    result,
    error_type: errorType,
  };
  console.log(JSON.stringify(line));
}

/** The name came from the caller. One we don't have could hold anything, so it isn't written down. */
export const safeToolName = (name: unknown): string => (typeof name === "string" && /^[a-z]+(_[a-z]+){0,5}$/.test(name) && name.length <= 64 ? name : "unknown");

/** How a call ended, from its answer and the error noted on the way. */
export function outcomeOf(answer: unknown, call: Pick<CurrentCall, "ran" | "errorType">): { result: CallResult; errorType: string | null } {
  const result = resultOfTool(answer);
  if (result === "forbidden") return { result, errorType: "role" };
  const text = (answer as { content?: { text?: string }[] } | undefined)?.content?.[0]?.text ?? "";
  if (result === "rate_limited") return { result, errorType: text.startsWith("Plan limit reached") ? "plan_limit" : "rate_limit" };
  if (result !== "error") return { result: result === "asked" ? "asked" : "ok", errorType: null };
  if (call.errorType) return { result: "error", errorType: call.errorType };
  // The SDK checks the input before the tool runs, and its answer after.
  if (!call.ran) return { result: "tool_error", errorType: "invalid_input" };
  if (text.startsWith("Output validation error")) return { result: "error", errorType: "invalid_output" };
  return { result: "tool_error", errorType: "refused" };
}

type Handler = (...args: unknown[]) => Promise<unknown>;
type CallTool = (request: { params: { name: string } }, call: ServerContext) => Promise<unknown>;

/**
 * Logs and traces every tools/call on `server`. Call it before the first tool
 * is registered (src/server.ts), so no tool can be forgotten.
 *
 * Two calls end before they get here and are logged where they are refused:
 * one without the scope the tool needs (below, the SDK asks first), and one
 * over the limit for all calls (src/call-limit.ts).
 */
export function logToolCalls(server: McpServer, ctx: TenantContext): void {
  const known = new Set<string>();

  const register = server.registerTool.bind(server) as unknown as (name: string, config: { scopeChallenge?: Handler }, handler: Handler) => unknown;
  const registering = (name: string, config: { scopeChallenge?: Handler }, handler: Handler) => {
    known.add(name);
    const { scopeChallenge } = config;
    const watched = scopeChallenge && {
      scopeChallenge: async (...args: unknown[]) => {
        const startedAt = Date.now();
        const refusal = await scopeChallenge(...args);
        if (refusal) logToolCall(ctx, name, startedAt, "forbidden", "missing_scope");
        return refusal;
      },
    };
    return register(name, { ...config, ...watched }, (...args) => {
      const call = currentCall.getStore();
      if (call) call.ran = true;
      return handler(...args);
    });
  };
  server.registerTool = registering as unknown as typeof server.registerTool;

  const set = server.server.setRequestHandler.bind(server.server) as unknown as (method: string, ...rest: unknown[]) => void;
  const setting = (method: string, ...rest: unknown[]) => {
    if (method !== "tools/call") return set(method, ...rest);
    const callTool = rest[0] as CallTool;
    set(method, (request: { params: { name: string } }, context: ServerContext) => {
      const tool = known.has(request.params.name) ? request.params.name : "unknown";
      const startedAt = Date.now();
      const call: CurrentCall = { requestId: ctx.requestId, ran: false };
      // The span's name and first two labels are OpenTelemetry's own for an MCP call.
      const labels = { "mcp.method.name": "tools/call", "gen_ai.tool.name": tool, "app.request_id": ctx.requestId, "app.org_id": ctx.orgId, "app.user_id": ctx.userId };
      return inSpan(`tools/call ${tool}`, labels, (span) =>
        currentCall.run(call, async () => {
          const finish = (result: CallResult, errorType: string | null) => {
            span.setAttributes({ "app.result": result, "error.type": errorType ?? undefined });
            logToolCall(ctx, tool, startedAt, result, errorType);
          };
          try {
            const answer = await callTool(request, context);
            const { result, errorType } = outcomeOf(answer, call);
            finish(result, errorType);
            return answer;
          } catch (err) {
            // Only the SDK throws here: for a tool that doesn't exist.
            if (tool === "unknown") finish("tool_error", "unknown_tool");
            else finish("error", call.errorType ?? "protocol_error");
            throw err;
          }
        }),
      );
    });
  };
  server.server.setRequestHandler = setting as unknown as typeof server.server.setRequestHandler;
}
