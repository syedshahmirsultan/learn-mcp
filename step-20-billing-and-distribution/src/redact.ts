/**
 * What may go into a log or a saved error (book lesson 19.10).
 *
 * An error is written by someone else: Postgres, a driver, an HTTP client.
 * Its message can quote a customer's row, or the connection string it failed
 * with. So nothing of ours logs `err.message` directly: it logs
 * describeError(err).
 */

/** Shapes a secret can have. The names are kept, so a log still says what was there. */
const SECRETS: readonly [RegExp, string][] = [
  // user:password@ in any URL, such as a connection string
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@]+@/gi, "$1:[secret]@"],
  // An Authorization header. The token itself is matched too, wherever it is.
  [/\b(Bearer|Basic|DPoP)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 [secret]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, "[token]"],
  // Webhook signing secrets, Stripe keys, and Neon's own passwords and keys
  [/\b(whsec_|sk_test_|sk_live_|rk_test_|rk_live_|npg_|napi_)[A-Za-z0-9+/=_-]+/g, "$1[secret]"],
  // password=..., "client_secret": "...", api-key: ...
  [/\b(password|passwd|pwd|secret|client_secret|api[_-]?key|access_token|refresh_token|code_verifier)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, "$1$2[secret]"],
];

/** The text without anything that looks like a secret, and not too long for a log line. */
export function withoutSecrets(text: string): string {
  let clean = text;
  for (const [pattern, instead] of SECRETS) clean = clean.replace(pattern, instead);
  return clean.length > 300 ? `${clean.slice(0, 300)}...` : clean;
}

export type ErrorDescription =
  | { kind: "postgres"; code: string; constraint?: string; table?: string; column?: string }
  | { kind: string; message: string };

/**
 * An error, WITHOUT row data and secrets. A Postgres error's message and
 * detail can quote the values involved (for example "Key (org_id,
 * email)=(org_a, ayesha@...) already exists"), so for a database error only
 * its SQLSTATE code and the names of the constraint, table and column are
 * kept. Those name the bug without copying a company's data into the logs.
 * Other errors (a timeout, a dropped connection) carry no rows, so their
 * message is kept, without anything that looks like a secret.
 */
export function describeError(err: unknown): ErrorDescription {
  const e = err as { name?: string; code?: unknown; constraint?: string; table?: string; column?: string; message?: string };
  if (typeof e?.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) {
    return { kind: "postgres", code: e.code, constraint: e.constraint, table: e.table, column: e.column };
  }
  return { kind: e?.name ?? "error", message: withoutSecrets(e?.message ?? String(err)) };
}

/** The same in one line, for an error that has to be thrown on. */
export function errorText(err: unknown): string {
  const d = describeError(err);
  return "code" in d ? `Postgres error ${d.code}${d.constraint ? ` (${d.constraint})` : ""}` : d.message;
}
