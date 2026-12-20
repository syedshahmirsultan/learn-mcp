import { describe, expect, it } from "vitest";
import { PlaybookItem } from "../src/company/playbook";
import { rpc } from "./rpc";

// Clients check our tool schemas with their own regex engine, not always
// JavaScript's. Python, for one, can't compile \p{...}, and ChatGPT then
// appears to show no tools at all, so one bad pattern hides every tool.

/** Why a pattern isn't portable, or null if it looks fine. */
function problemWith(pattern: string): string | null {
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
function patternsIn(schema: unknown): string[] {
  if (Array.isArray(schema)) return schema.flatMap(patternsIn);
  if (schema === null || typeof schema !== "object") return [];
  return Object.entries(schema).flatMap(([key, value]) => (key === "pattern" && typeof value === "string" ? [value] : patternsIn(value)));
}

describe("tool schemas work outside JavaScript", () => {
  it("the check itself catches the pattern that broke ChatGPT", () => {
    expect(problemWith("^[^\\p{Cc}\\p{Cf}]+$")).toContain("\\p{");
    expect(problemWith("^[^`]+$")).toBeNull();
  });

  it("no tool sends a pattern another regex engine can't read", async () => {
    const { tools } = (await rpc(1, "tools/list", {})).result;
    const found = tools.flatMap((t: { name: string; inputSchema: unknown; outputSchema?: unknown }) =>
      patternsIn([t.inputSchema, t.outputSchema]).map((pattern) => ({ tool: t.name, pattern, problem: problemWith(pattern) })),
    );
    // Guards against the walk silently finding nothing.
    expect(found.length).toBeGreaterThan(5);
    expect(found.filter((f: { problem: string | null }) => f.problem)).toEqual([]);
  });
});

describe("the playbook rule still runs on the server", () => {
  it.each(["two\nlines", "a\ttab", "zero\u200bwidth", "bell\u0007here", "back`tick"])("refuses %j", (item) => {
    expect(PlaybookItem.safeParse(item).success).toBe(false);
  });
  it.each(["Green tea: no discount above 10%", "چائے پر رعایت نہیں"])("accepts %j", (item) => {
    expect(PlaybookItem.safeParse(item).success).toBe(true);
  });
});
