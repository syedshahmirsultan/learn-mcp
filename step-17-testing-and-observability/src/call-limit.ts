import { userState } from "./state";
import { CALL_LIMIT } from "./state/user-state";
import { errorType } from "./observe/current-call";
import { logToolCall, safeToolName } from "./observe/tool-calls";
import { describeError } from "./redact";
import type { TenantContext } from "./tenant";

/**
 * The limit on ALL of a user's calls: reading tools, events/poll, tasks/get,
 * resources, lists, everything. Each one opens database connections that all
 * companies share, so a looping model or a script has to be stopped too.
 *
 * It is checked at the door (src/index.ts), not in each tool, so no method can
 * be forgotten. Calls that change data, and searches that use the AI model,
 * have a smaller limit of their own on top (src/tools/errors.ts).
 *
 * Returns the refusal, or null when the request may go on. If the count can't
 * be checked, the request is refused: a limit that disappears when something
 * breaks is no limit.
 */
export async function callLimitProblem(request: Request, ctx: TenantContext): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let body: unknown;
  try {
    body = await request.clone().json();
  } catch {
    return null; // not JSON: the SDK refuses it
  }
  // Older protocol versions allow several calls in one request: count each. A
  // message without an ID is a notification, which asks for nothing.
  const calls = (Array.isArray(body) ? body : [body]).filter((m) => m?.id !== undefined && typeof m?.method === "string");
  if (calls.length === 0) return null;

  const startedAt = Date.now();
  /** These calls end here, so this is where they are logged. */
  const logCalls = (result: "rate_limited" | "error", errorType: string) => {
    for (const { method, params } of calls) if (method === "tools/call") logToolCall(ctx, safeToolName(params?.name), startedAt, result, errorType);
  };
  const id = calls.length === 1 ? calls[0].id : null;
  let wait: number;
  try {
    const limit = await userState(ctx).takeCalls("any", calls.length);
    if (limit.allowed) return null;
    wait = limit.retryAfterSeconds;
  } catch (err) {
    logCalls("error", errorType(err));
    console.error("call limit unavailable", { orgId: ctx.orgId, requestId: ctx.requestId, error: describeError(err) });
    return Response.json({ jsonrpc: "2.0", id, error: { code: -32603, message: "The service is unavailable right now. Try again shortly." } }, { status: 503 });
  }

  logCalls("rate_limited", "rate_limit");
  const text = `Rate limit reached: at most ${CALL_LIMIT} calls are allowed per user per minute. Nothing was done. Try again in ${wait} second${wait === 1 ? "" : "s"}, not sooner.`;
  // A model reads a tool's result, but usually not an HTTP error: so tell it there.
  if (calls.length === 1 && calls[0].method === "tools/call") {
    return Response.json({ jsonrpc: "2.0", id, result: { resultType: "complete", isError: true, content: [{ type: "text", text }] } });
  }
  return Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: text } }, { status: 429, headers: { "Retry-After": String(wait) } });
}
