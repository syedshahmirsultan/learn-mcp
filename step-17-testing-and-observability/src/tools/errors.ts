import type { ServerContext } from "@modelcontextprotocol/server";
import { userState } from "../state";
import { SEARCH_LIMIT, WRITE_LIMIT } from "../state/user-state";
import { currentCall, noteError } from "../observe/current-call";
import { describeError } from "../redact";
import type { TenantContext } from "../tenant";
import type { TenantEnvelope } from "../tenant/context";

/**
 * Tool errors the model can act on.
 *
 * A tool never throws to the client. Instead it returns isError: true with a
 * message that says what went wrong and what to do next, so the model can fix
 * its call or tell the user, instead of hitting an opaque failure.
 *
 * Invalid input never reaches a handler: the SDK checks it against the Zod
 * schema first and returns isError: true with the schema's messages, which
 * is why the schemas carry their own error text.
 */
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * Like guard, for a tool that WRITES. Two differences.
 *
 * 1. It checks the user's rate limit before anything else (UserState,
 *    src/state). It is done here, not in each tool, so every write tool has
 *    it and none can forget. If the limit can't be checked, the write is
 *    refused: a limit that disappears when something breaks is no limit.
 *    (Input that doesn't match the tool's schema never gets this far, so it
 *    isn't counted.)
 *
 * 2. Its message can't promise "nothing was
 * changed": if the connection broke just as COMMIT was sent, the write may
 * have been saved. So it tells the model to check before trying again,
 * instead of retrying blindly and creating the same order twice.
 */
export function guardWrite<A, R>(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  tool: string,
  checkWith: string,
  handler: (args: A, call: ServerContext) => Promise<R>,
) {
  return async (args: A, call: ServerContext) => {
    try {
      const limit = await userState(ctx).takeWriteCall();
      if (!limit.allowed) {
        const wait = `${limit.retryAfterSeconds} second${limit.retryAfterSeconds === 1 ? "" : "s"}`;
        return toolError(
          `Rate limit reached: at most ${WRITE_LIMIT} calls that change data are allowed per user per minute. ${tool} did nothing and nothing was changed. Try ${tool} again in ${wait}, not sooner. If other changes are waiting too, tell the user which ones are done and which are not. Tools that only read still work.`,
        );
      }
    } catch (err) {
      logFailure(tool, err);
      return toolError(`${tool} could not start just now, so nothing was changed. Wait a moment and try once more; if it fails again, tell the user the sales service is unavailable.`);
    }
    try {
      return await handler(args, call);
    } catch (err) {
      logFailure(tool, err);
      return toolError(
        `${tool} could not reach the database just now, so it may or may not have been saved. Do NOT simply call ${tool} again: first use ${checkWith} to check whether it was saved, and only retry if it wasn't. If it keeps failing, tell the user the sales service is unavailable.`,
      );
    }
  };
}

/**
 * Like guard, for a tool that searches with the AI model. Its quota is shared
 * by every company, so a search has a smaller limit than other reads.
 */
export function guardSearch<A, R>(ctx: Pick<TenantContext, "orgId" | "userId">, tool: string, handler: (args: A) => Promise<R>) {
  return guard(tool, async (args: A) => {
    const limit = await userState(ctx).takeCalls("search");
    if (limit.allowed) return handler(args);
    return toolError(
      `Rate limit reached: at most ${SEARCH_LIMIT} searches are allowed per user per minute. Nothing was searched. Try ${tool} again in ${limit.retryAfterSeconds} second${limit.retryAfterSeconds === 1 ? "" : "s"}, not sooner. Other tools still work.`,
    );
  });
}

/**
 * Runs a tool handler and turns an unexpected failure (for example, Neon or
 * D1 being briefly unreachable) into a recoverable error. The real error goes
 * to the Worker's logs, not to the model, so no SQL or connection detail leaks.
 */
export function guard<A, R>(tool: string, handler: (args: A) => Promise<R>) {
  return async (args: A) => {
    try {
      return await handler(args);
    } catch (err) {
      logFailure(tool, err);
      return toolError(
        `${tool} could not reach the database just now. This tool only reads, so nothing was changed. Wait a moment and try once more; if it fails again, tell the user the sales service is unavailable.`,
      );
    }
  };
}

/**
 * Logs a failure without any row data or secret (src/redact.ts), and leaves its
 * type for the tool call's own log line. The request ID joins the two. Work
 * outside a tool call, such as a queue message, passes its `ids` instead.
 */
export function logFailure(tool: string, err: unknown, ids: Partial<TenantEnvelope> = {}): void {
  noteError(err);
  const { orgId, userId, requestId = currentCall.getStore()?.requestId } = ids;
  console.error(`${tool} failed`, { ...describeError(err), ...(orgId && { orgId }), ...(userId && { userId }), ...(requestId && { requestId }) });
}
