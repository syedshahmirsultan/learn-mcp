import { describe, expect, it } from "vitest";
import { everyTool } from "./rpc";
import { patternsIn, problemWith } from "./portable-patterns";

describe("tool schemas work outside JavaScript", () => {
  it("the check itself catches the pattern that broke ChatGPT", () => {
    expect(problemWith("^[^\\p{Cc}\\p{Cf}]+$")).toContain("\\p{");
    expect(problemWith("^[^`]+$")).toBeNull();
  });

  it("no tool sends a pattern another regex engine can't read", async () => {
    const { tools } = (await everyTool());
    const found = tools.flatMap((t: { name: string; inputSchema: unknown; outputSchema?: unknown }) =>
      patternsIn([t.inputSchema, t.outputSchema]).map((pattern) => ({ tool: t.name, pattern, problem: problemWith(pattern) })),
    );
    // Guards against the walk silently finding nothing.
    expect(found.length).toBeGreaterThanOrEqual(3);
    expect(found.filter((f: { problem: string | null }) => f.problem)).toEqual([]);
  });
});
