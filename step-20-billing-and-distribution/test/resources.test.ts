import { describe, expect, it } from "vitest";
import { widgetUri } from "../src/widgets/resources";
import { rpc } from "./rpc";

// The sales schema as a resource, over the modern (2026-07-28) protocol.

describe("sales://schema resource", () => {
  it("is listed and reads back as markdown", async () => {
    const listed = await rpc(1, "resources/list", {});
    // The schema, the widgets (test/widgets.test.ts covers those) and each
    // skill's SKILL.md (test/skills.test.ts covers those).
    expect(listed.result.resources).toEqual([
      expect.objectContaining({ uri: "sales://schema", mimeType: "text/markdown" }),
      expect.objectContaining({ uri: widgetUri("dashboard"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("answer-table"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("draft-summary"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("import-status"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("plan-usage"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("orders-table"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("sales-chart"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("order-form"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: widgetUri("task-status"), mimeType: "text/html;profile=mcp-app" }),
      expect.objectContaining({ uri: "skill://stockroom/monthly-sales-review/SKILL.md", mimeType: "text/markdown" }),
      expect.objectContaining({ uri: "skill://stockroom/sales-event-follow-up/SKILL.md", mimeType: "text/markdown" }),
    ]);

    const read = await rpc(2, "resources/read", { uri: "sales://schema" }, "sales://schema");
    const [content] = read.result.contents;
    expect(content.mimeType).toBe("text/markdown");
    expect(content.text).toContain("# Sales database");
    expect(content.text).toContain("primary key: PRIMARY KEY (org_id, order_id, product_id)");
  });

  it("answers an unknown URI with an error", async () => {
    const res = await rpc(3, "resources/read", { uri: "note://anything" }, "note://anything");
    expect(res.result).toBeUndefined();
    expect(res.error).toBeDefined();
  });
});
