import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult, updateModelContext } from "../shared/fake-host";
import { OrderCard } from "./OrderCard";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const item = (product_id: number, name: string, quantity: number, received: number) => ({ product_id, name, size: "", unit: "packet", quantity, unit_cost: 100, received, outstanding: quantity - received });
const card = (state: string, actions: string[], more: object = {}) => ({
  order: {
    order_number: "PO-1002", state, late: false, supplier: "Chaman", supplier_phone: "000-2", expected_on: "2027-01-03", notes: null, currency: "PKR",
    total: 4900, lines_without_cost: 0, items: [item(1, "Oil", 25, 10), item(2, "Biscuits", 24, 24)], ...more,
  },
  actions,
});
const QUESTION = { confirmation_required: true, summary: "Place PO-1002 with Chaman?", word: "PO-1002", confirmation_token: "token-1" };
const text = () => document.body.textContent!.replaceAll("\u00a0", " ");
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

describe("OrderCard", () => {
  it("shows the order, and only the buttons the server allows", () => {
    hostSends({ result: card("partly_received", ["receive"], { late: true }) });
    const { rerender } = render(<OrderCard />);
    expect(text()).toContain("PO-1002Partly received, late");
    expect(text()).toContain("PKR 4,900.00");
    expect(buttons()).toEqual(["Receive delivery"]);
    hostSends({ result: card("draft", []) });
    rerender(<OrderCard />);
    expect(buttons()).toEqual([]);
    expect(text()).toContain("A manager places this order");
  });

  it("receives what came: it starts with what is still missing, and never more than that", async () => {
    hostSends({ result: card("partly_received", ["receive"]) });
    callServerTool.mockResolvedValue(toolResult(card("partly_received", ["receive"])));
    render(<OrderCard />);
    await click("Receive delivery");
    const [oil, ...others] = screen.getAllByRole<HTMLInputElement>("spinbutton");
    expect(others).toEqual([]); // all the biscuits have come
    expect(oil.value).toBe("15");
    const add = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add to stock" });
    for (const wrong of ["16", "0", ""]) {
      fireEvent.change(oil, { target: { value: wrong } });
      expect(add().disabled, wrong).toBe(true);
    }
    fireEvent.change(oil, { target: { value: "4" } });
    await click("Add to stock");
    expect(callServerTool).toHaveBeenCalledWith({ name: "receive_delivery", arguments: { order_number: "PO-1002", lines: [{ product_id: 1, quantity: 4 }] } });
    expect(screen.getByRole("status").textContent).toContain("added to the stock");
    expect(updateModelContext.mock.calls[0][0].content[0].text).toContain("PO-1002");
  });

  it("places only after the server's question: the first click changes nothing", async () => {
    hostSends({ result: card("draft", ["place", "cancel"]) });
    callServerTool.mockResolvedValueOnce(toolResult(QUESTION)).mockResolvedValueOnce(toolResult(card("placed", ["receive", "cancel"])));
    render(<OrderCard />);
    await click("Place order");
    expect(text()).toContain("Place PO-1002 with Chaman?");
    expect(updateModelContext).not.toHaveBeenCalled();
    await click("Yes, go ahead");
    expect(callServerTool.mock.calls.map(([c]) => c)).toEqual([
      { name: "place_purchase_order", arguments: { order_number: "PO-1002" } },
      { name: "place_purchase_order", arguments: { order_number: "PO-1002", confirmation_token: "token-1" } },
    ]);
    expect(text()).toContain("The order is placed.");
    expect(buttons()).toEqual(["Receive delivery", "Cancel order"]);
  });

  it("going back from the question sends nothing", async () => {
    hostSends({ result: card("draft", ["place", "cancel"]) });
    callServerTool.mockResolvedValue(toolResult(QUESTION));
    render(<OrderCard />);
    await click("Cancel order");
    await click("Go back");
    expect(callServerTool).toHaveBeenCalledTimes(1);
    expect(buttons()).toEqual(["Place order", "Cancel order"]);
  });

  it("a question that the model's own call got is answered in the chat, not here", () => {
    hostSends({ result: QUESTION });
    render(<OrderCard />);
    expect(text()).toContain("Waiting for your answer in the chat");
    expect(buttons()).toEqual([]);
  });

  it("shows the server's refusal and keeps the order in sight", async () => {
    hostSends({ result: card("draft", ["place"]) });
    callServerTool.mockResolvedValue(toolFailure("403 Forbidden: only managers can do this."));
    render(<OrderCard />);
    await click("Place order");
    expect(screen.getByRole("alert").textContent).toContain("403 Forbidden");
    expect(text()).toContain("Chaman");
  });
});
