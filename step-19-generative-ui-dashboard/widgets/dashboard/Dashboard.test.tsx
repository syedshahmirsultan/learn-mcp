import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hostSends, resetHost } from "../shared/fake-host";
import { money } from "../shared/format";
import { Dashboard, type DashboardResult } from "./Dashboard";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});
const text = () => document.body.textContent!;
const revenue = { kind: "kpi" as const, metric: "revenue", title: "Revenue", format: "money" as const, value: 900, previous: 600, change: 0.5, message: null };
const months = { kind: "chart" as const, by: "month" as const, from: "2026-07-01", to: "2026-09-30", groups: 3, rows: [{ month: "2026-07", orders: 1, revenue: 900 }], message: null };
const orders = {
  kind: "table" as const, of: "large_orders" as const, matching: { orders: 7, revenue: 5000 }, message: null,
  orders: [{ order_no: "SO-1", order_date: "2026-07-02", customer: "Ayesha Khan", city: "Lahore", products: "Green Tea", lines: 1, units: 2, total: 900 }],
};
const screenOf = (parts: DashboardResult["parts"], more: Partial<DashboardResult> = {}): DashboardResult => ({
  period: { from: "2026-07-01", to: "2026-09-30", label: "Jul to Sep 2026", so_far: false },
  compared_with: { from: "2026-04-01", to: "2026-06-30", label: "Apr to Jun 2026" },
  currency: "PKR", notes: [], parts, ...more,
});

describe("Dashboard", () => {
  it("shows cards, then charts, then the table, in whatever order they were asked for", () => {
    hostSends({ result: screenOf([orders, months, revenue]) });
    render(<Dashboard />);
    const at = ["▲ up", "Revenue by month", "Large orders"].map((part) => text().indexOf(part));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text()).toContain("Sales, Jul to Sep 2026");
    expect(text()).toContain(`PKR ${money.format(900)}`);
    expect(text()).toContain("from Apr to Jun 2026");
    expect(text()).toContain("7 in all");
  });

  it("marks a running period, and shows how far the target is", () => {
    const target = { ...revenue, metric: "target_progress", title: "Sales target", format: "percent" as const, value: 0.62, previous: null, change: null, message: "372,000 of 600,000" };
    hostSends({ result: screenOf([target], { period: { from: "2026-12-01", to: "2026-12-30", label: "1 Dec to 30 Dec 2026, so far", so_far: true } }) });
    render(<Dashboard />);
    expect(text()).toContain("Sales target, so far");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("62");
    expect(text()).toContain("372,000 of 600,000");
  });

  it("says why a card has no figure, and why a period is empty", () => {
    hostSends({
      result: screenOf(
        [{ ...revenue, metric: "large_orders", title: "Large orders", format: "count", value: null, previous: null, change: null, message: "No large-order amount is set." }, { ...months, rows: [], message: "No sales in this period." }],
        { notes: ["No orders in this period. Your newest order is from 2025-12-30."] },
      ),
    });
    render(<Dashboard />);
    for (const words of ["No large-order amount is set.", "No sales in this period.", "Your newest order is from 2025-12-30."]) expect(text()).toContain(words);
    expect(document.querySelector("svg")).toBeNull();
  });

  it("shows zero as zero, and no currency when the company has none", () => {
    hostSends({ result: screenOf([{ ...revenue, value: 0 }], { currency: null }) });
    render(<Dashboard />);
    expect(document.querySelector(".kpi-value")?.textContent).toBe(money.format(0));
  });

  it("says what it is waiting for, or what went wrong", () => {
    const { rerender } = render(<Dashboard />);
    expect(text()).toBe("Loading the dashboard…");
    hostSends({ toolError: "Give either period, or both from and to." });
    rerender(<Dashboard />);
    expect(text()).toBe("Give either period, or both from and to.");
  });
});
