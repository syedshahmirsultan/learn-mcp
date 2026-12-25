import { userState } from "../state";
import { WRITE_LIMIT } from "../state/user-state";
import type { TenantContext } from "../tenant";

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
  handler: (args: A) => Promise<R>,
) {
  return async (args: A) => {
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
      return await handler(args);
    } catch (err) {
      logFailure(tool, err);
      return toolError(
        `${tool} could not reach the database just now, so it may or may not have been saved. Do NOT simply call ${tool} again: first use ${checkWith} to check whether it was saved, and only retry if it wasn't. If it keeps failing, tell the user the sales service is unavailable.`,
      );
    }
  };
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
 * Logs a failure WITHOUT any row data (book lesson 19.10: rows stay out of
 * logs). A Postgres error's message and detail can quote the values involved
 * (for example "Key (org_id, email)=(org_a, ayesha@...) already exists"), so
 * for a database error only its SQLSTATE code and the names of the
 * constraint, table and column are logged. Those name the bug without
 * copying a company's data into the Worker's logs. Other errors (a timeout,
 * a dropped connection) carry no rows, so their message is kept.
 */
export function logFailure(tool: string, err: unknown): void {
  const e = err as { name?: string; code?: unknown; constraint?: string; table?: string; column?: string; message?: string };
  const isPostgresError = typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code);
  console.error(
    `${tool} failed`,
    isPostgresError
      ? { kind: "postgres", code: e.code, constraint: e.constraint, table: e.table, column: e.column }
      : { kind: e?.name ?? "error", message: e?.message ?? String(err) },
  );
}