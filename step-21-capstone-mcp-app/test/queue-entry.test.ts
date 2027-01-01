import { env } from "cloudflare:workers";
import { createMessageBatch } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";

describe("the Worker's queue() handler", () => {
  it("refuses a queue it has no consumer for, so its messages are retried and not lost", async () => {
    // For example a queue added to cloudflare.config.ts and forgotten in src/index.ts.
    const batch = createMessageBatch("learn-mcp-step-21-invoices", [{ id: "1", timestamp: new Date(), attempts: 1, body: {} }]);
    await expect(worker.queue(batch, env)).rejects.toThrow("No consumer for the queue learn-mcp-step-21-invoices");
  });
});
