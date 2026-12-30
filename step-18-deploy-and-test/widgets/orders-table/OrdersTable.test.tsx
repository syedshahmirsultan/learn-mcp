import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult } from "../shared/fake-host";
import { OrdersTable } from "./OrdersTable";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const order = (order_no: string) => ({ order_no, order_date: "2025-12-31", customer: "Ayesha Khan", city: "Lahore", products: "Green Tea", lines: 1, units: 2, total: 900 });
const page = (numbers: string[], nextCursor: string | null, orders = 3) => ({ orders: numbers.map(order), nextCursor, matching: { orders, revenue: 2700 } });
/** The order numbers on the screen, from top to bottom. */
const shown = () => [...document.querySelectorAll("tbody tr td:nth-child(2)")].map((cell) => cell.textContent);

describe("OrdersTable", () => {
  it("says what it is waiting for, that nothing matches, or what went wrong", () => {
    const { rerender } = render(<OrdersTable />);
    expect(document.body.textContent).toBe("Loading orders…");
    hostSends({ result: page([], null, 0) });
    rerender(<OrdersTable />);
    expect(document.body.textContent).toBe("No orders match these filters.");
    hostSends({ toolError: "limit must be 50 or less." });
    rerender(<OrdersTable />);
    expect(document.body.textContent).toBe("limit must be 50 or less.");
  });

  it("counts one order as one order", () => {
    hostSends({ result: page(["SO-1"], null, 1) });
    render(<OrdersTable />);
    expect(document.querySelector(".orders-summary")?.textContent).toMatch(/^1 matching order, revenue/);
  });

  it("Load more asks for the next page with the same filters, and adds it below", async () => {
    hostSends({ input: { customer: "Ayesha", limit: 2, cursor: "first" }, result: page(["SO-3", "SO-2"], "next") });
    callServerTool.mockResolvedValue(toolResult(page(["SO-1"], null)));
    render(<OrdersTable />);
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByText("SO-1");
    expect(callServerTool.mock.calls).toEqual([[{ name: "list_orders", arguments: { customer: "Ayesha", limit: 2, cursor: "next" } }]]);
    expect(shown()).toEqual(["SO-3", "SO-2", "SO-1"]);
    // That was the last page.
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the orders and the button when the next page fails", async () => {
    hostSends({ result: page(["SO-3"], "next") });
    callServerTool.mockResolvedValue(toolFailure("Too many calls. Try again in 20 seconds."));
    render(<OrdersTable />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByText("Too many calls. Try again in 20 seconds.");
    expect(shown()).toEqual(["SO-3"]);
    expect(screen.getByRole("button").textContent).toBe("Load more");
  });
});
