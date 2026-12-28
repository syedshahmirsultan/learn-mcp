import { describe, expect, it } from "vitest";
import { rpc } from "./rpc";

describe("review_sales prompt", () => {
  it("is listed with one optional year argument", async () => {
    const listed = await rpc(1, "prompts/list", {});
    expect(listed.result.prompts).toEqual([
      expect.objectContaining({ name: "review_sales", arguments: [expect.objectContaining({ name: "year", required: false })] }),
    ]);
  });

  it("points the model at the read-only sales tools", async () => {
    const res = await rpc(2, "prompts/get", { name: "review_sales", arguments: { year: "2025" } }, "review_sales");
    const text: string = res.result.messages[0].content.text;
    for (const word of ["get_sales_summary by month, from 2025-01-01 to 2025-12-31", "by customer", "answer_business_question", "with year 2025", "inactive_customers"]) {
      expect(text).toContain(word);
    }
  });

  it("rejects a year that isn't a year", async () => {
    const res = await rpc(3, "prompts/get", { name: "review_sales", arguments: { year: "last year" } }, "review_sales");
    expect(res.result).toBeUndefined();
    expect(res.error.message).toContain("a year such as 2025");
  });
});
