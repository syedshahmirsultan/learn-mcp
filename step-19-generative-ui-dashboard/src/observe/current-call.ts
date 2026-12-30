import { AsyncLocalStorage } from "node:async_hooks";
import { describeError } from "../redact";

/**
 * What went wrong during the tool call that is running now. A tool catches its
 * own errors and answers with words for the model, so the log line at the end
 * (./tool-calls.ts) would never see the error. logFailure leaves its TYPE here.
 *
 * AsyncLocalStorage gives every call its own note, also when many run at once
 * in the same Worker. Nothing here outlives the call.
 */
export interface CurrentCall {
  requestId: string;
  /** False until the tool itself starts: the SDK refuses bad input before that. */
  ran: boolean;
  errorType?: string;
}

export const currentCall = new AsyncLocalStorage<CurrentCall>();

/** Remembers the first error of the running call, if there is one running. */
export function noteError(err: unknown): void {
  const call = currentCall.getStore();
  if (call) call.errorType ??= errorType(err);
}

/**
 * An error as one short word to count and filter by, never its message: a
 * message can quote a customer's row. Examples: "postgres_23505" (a Postgres
 * error code), "ECONNREFUSED", "timeout", "TypeError".
 */
export function errorType(err: unknown): string {
  const d = describeError(err);
  if ("code" in d) return `postgres_${d.code}`;
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^E[A-Z_]{2,30}$/.test(code)) return code;
  if (/time(d )?-?out/i.test(d.message)) return "timeout";
  return /^[A-Za-z]{1,40}$/.test(d.kind) ? d.kind : "Error";
}
