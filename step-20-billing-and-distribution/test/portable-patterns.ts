// Clients check our tool and event schemas with their own regex engine, not always
// JavaScript's. Python, for one, can't compile \p{...}, and ChatGPT then
// appears to show no tools at all, so one bad pattern hides every tool.

/** Why a pattern isn't portable, or null if it looks fine. */
export function problemWith(pattern: string): string | null {
  // JavaScript-only syntax that Python's re refuses: \p{..}, \P{..}, \u{..},
  // \cX, \k<name>, (?<name>...) and the v flag's set operations.
  const jsOnly = /\\[pP]\{|\\u\{|\\c[A-Za-z]|\\k<|\(\?<[^=!]|&&/.exec(pattern);
  if (jsOnly) return `uses ${jsOnly[0]}, which only JavaScript understands`;
  try {
    // No flags: JSON Schema has nowhere to say "use the u flag".
    new RegExp(pattern);
    return null;
  } catch (err) {
    return String(err);
  }
}

/** Every `pattern` in a JSON Schema, however deep. */
export function patternsIn(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(patternsIn);
  if (schema === null || typeof schema !== "object") return [];
  return Object.entries(schema).flatMap(([key, value]) => (key === "pattern" && typeof value === "string" ? [value] : patternsIn(value)));
}
