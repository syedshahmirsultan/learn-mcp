import { describe, expect, it } from "vitest";
import { createNote, rpc } from "./rpc";

// Notes as resources, over the modern (2026-07-28) protocol.

describe("notes as resources", () => {
  it("lists each note at note://{id} and reads it back as markdown", async () => {
    const id = await createNote("Pricing call", "Customer wants a #pricing review.");
    const uri = `note://${id}`;

    const listed = await rpc(2, "resources/list", {});
    expect(listed.result.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uri, name: "Pricing call", title: "Pricing call", mimeType: "text/markdown" }),
      ]),
    );

    const templates = await rpc(3, "resources/templates/list", {});
    expect(templates.result.resourceTemplates[0].uriTemplate).toBe("note://{id}");

    const read = await rpc(4, "resources/read", { uri }, uri);
    expect(read.result.contents).toEqual([
      { uri, mimeType: "text/markdown", text: "# Pricing call\n\nCustomer wants a #pricing review." },
    ]);
  });

  it("answers an unknown or malformed note URI with a not-found error", async () => {
    for (const uri of [`note://${crypto.randomUUID()}`, "note://shopping-list"]) {
      const res = await rpc(5, "resources/read", { uri }, uri);
      expect(res.result).toBeUndefined();
      expect(res.error.message).toContain("No note has the URI");
    }
  });

  // The list-changed notification is checked by hand with two curl commands
  // against npm run dev instead. It cannot run here: the Vitest plugin
  // refuses to read one request's stream (the listen stream) while another
  // request (create_note) writes to it ("Cannot perform I/O on behalf of a
  // different request"), although wrangler dev delivers it fine.
});
