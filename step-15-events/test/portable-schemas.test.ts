import { describe, expect, it } from "vitest";
import { PlaybookItem } from "../src/company/playbook";
import { rpc } from "./rpc";
import { patternsIn, problemWith } from "./portable-patterns";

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
