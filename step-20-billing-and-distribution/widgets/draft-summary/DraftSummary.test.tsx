import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult, updateModelContext } from "../shared/fake-host";
import { DraftSummary } from "./DraftSummary";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});
const draft = { has_draft: true, customerEmail: "ayesha@khanstationers.pk", orderDate: null, items: [{ product: "Green Tea", quantity: 2 }], ready_to_submit: true };
const QUESTION = { confirmation_required: true, summary: "Record the draft as a real order?", confirmation_token: "t1" };
const SAVED = { order_no: "SO-1120", order_date: "2026-12-30", customer: "Ayesha Khan", lines: [{ product: "Green Tea", quantity: 2, unit_price: 450, line_total: 900 }], total: 900 };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const text = () => document.body.textContent;

describe("DraftSummary", () => {
  it("submits the draft itself, after the server's question, and never through create_order", async () => {
    hostSends({ result: draft });
    callServerTool.mockResolvedValueOnce(toolResult(QUESTION)).mockResolvedValueOnce(toolResult(SAVED));
    render(<DraftSummary />);
    fireEvent.click(button("Submit"));
    await screen.findByText("Record the draft as a real order?");
    fireEvent.click(button("Submit order"));
    await screen.findByText("Order SO-1120 recorded");
    // No customer or products are sent: the server takes them from the draft.
    expect(callServerTool.mock.calls).toEqual([
      [{ name: "submit_draft", arguments: {} }],
      [{ name: "submit_draft", arguments: { confirmation_token: "t1" } }],
    ]);
    expect(updateModelContext.mock.calls[0][0].content[0].text).toContain("don't submit or create it again");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("can't be submitted while something is missing, and says what", () => {
    hostSends({ result: { ...draft, customerEmail: null, items: [], ready_to_submit: false } });
    render(<DraftSummary />);
    expect(button("Submit").disabled).toBe(true);
    expect(text()).toContain("Still needed: a customer and at least one product.");
  });

  it("keeps the draft on the screen when the server refuses", async () => {
    hostSends({ result: draft });
    callServerTool.mockResolvedValue(toolFailure("The user has no draft order, so nothing was submitted."));
    render(<DraftSummary />);
    fireEvent.click(button("Submit"));
    await screen.findByText(/nothing was submitted/);
    expect(text()).toContain("Green Tea");
  });

  it("has nothing to submit without a draft", () => {
    hostSends({ result: { ...draft, has_draft: false, items: [] } });
    render(<DraftSummary />);
    expect(text()).toBe("You have no draft order.");
  });
});
