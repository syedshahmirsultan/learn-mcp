import { describe, expect, it } from "vitest";
import { rpc } from "./rpc";

describe("summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const listed = await rpc(1, "prompts/list", {});
    expect(listed.result.prompts).toEqual([
      expect.objectContaining({
        name: "summarize_notes",
        arguments: [expect.objectContaining({ name: "tag", required: false })],
      }),
    ]);
  });

  it("builds a message that points the model at the notes tools and resources", async () => {
    const res = await rpc(2, "prompts/get", { name: "summarize_notes", arguments: {} }, "summarize_notes");
    const text: string = res.result.messages[0].content.text;
    expect(res.result.messages[0].role).toBe("user");
    for (const word of ["list_notes", "note://{id}", "get_note", "Use every note"]) expect(text).toContain(word);
  });

  it("narrows to a hashtag, with or without the #", async () => {
    for (const tag of ["pricing", "#pricing"]) {
      const res = await rpc(3, "prompts/get", { name: "summarize_notes", arguments: { tag } }, "summarize_notes");
      expect(res.result.messages[0].content.text).toContain("contains the hashtag #pricing");
    }
  });

  it("rejects a tag that is not one word", async () => {
    const res = await rpc(4, "prompts/get", { name: "summarize_notes", arguments: { tag: "two words" } }, "summarize_notes");
    expect(res.result).toBeUndefined();
    expect(res.error.message).toContain("one word");
  });
});
