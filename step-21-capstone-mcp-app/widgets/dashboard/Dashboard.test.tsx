import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hostSends, resetHost, sendMessage } from "../shared/fake-host";
import { Dashboard } from "./Dashboard";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const cardOf = (name: string, title: string, value: number, format = "count") => ({ name, title, value, format, note: null });
const overview = {
  currency: "PKR",
  days: 30,
  cards: [cardOf("stock_value", "Stock value at cost", 70165, "money"), cardOf("low_items", "Low items", 2), cardOf("late_orders", "Late orders", 1)],
  most_used: [{ product_id: 1, name: "Basmati rice", size: "", unit: "kg", quantity: 18.5 }],
  low_list: null,
  open_order_list: null,
};
const text = () => document.body.textContent!.replaceAll("\u00a0", " ");
const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);

describe("Dashboard", () => {
  it("shows the figures, with money in the company's currency and goods in their own unit", () => {
    hostSends({ result: overview });
    render(<Dashboard />);
    expect(text()).toContain("PKR 70,165.00");
    expect(text()).toContain("Used most, last 30 days");
    expect(text()).toContain("18.5 kg");
    expect(text()).not.toContain("PKR 18.50");
  });

  it("offers the next screen only when there is something to do there", async () => {
    hostSends({ result: overview });
    const { rerender } = render(<Dashboard />);
    expect(buttons()).toEqual(["Show what is low", "Reorder what is low", "Show late orders"]);
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Show what is low" })));
    expect(sendMessage).toHaveBeenCalledWith({ role: "user", content: [{ type: "text", text: "Show me the products that are low." }] });
    hostSends({ result: { ...overview, cards: overview.cards.map((c) => ({ ...c, value: 0 })) } });
    rerender(<Dashboard />);
    expect(buttons()).toEqual([]);
  });

  it("lists what to count, and how old each count is", () => {
    const spray = { product_id: 3, name: "Ironing spray", size: "500 ml", unit: "bottle", on_hand: 7, last_counted: null };
    hostSends({ result: { ...overview, cards: [], most_used: null, count_list: { products: [spray], total: 12 } } });
    const { rerender } = render(<Dashboard />);
    expect(text()).toContain("12 not counted in 7 days, showing 1.");
    expect(screen.getAllByRole("row")[1].textContent).toBe("Ironing spray, 500 ml7 bottlesNever");
    hostSends({ result: { ...overview, count_list: { products: [], total: 0 } } });
    rerender(<Dashboard />);
    expect(text()).toContain("Everything was counted in the last 7 days.");
  });

  it("shows only the parts it was sent, and says when a list is empty", () => {
    hostSends({ result: { ...overview, cards: [], most_used: null, low_list: { products: [], total: 0 }, open_order_list: { orders: [], total: 0 } } });
    render(<Dashboard />);
    expect(text()).toContain("Nothing is low.");
    expect(text()).toContain("No order is open.");
    expect(text()).not.toContain("Used most");
  });
});
