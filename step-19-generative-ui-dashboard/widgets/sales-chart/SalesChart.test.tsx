import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { money } from "../shared/format";
import { hostSends, resetHost } from "../shared/fake-host";
import { SalesChart } from "./SalesChart";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const summary = (groupBy: string, rows: object[], groups = rows.length) => ({ groupBy, from: null, to: null, total: { orders: 3, revenue: 300 }, groups, rows });

describe("SalesChart", () => {
  it("says what it is waiting for, that there is nothing, or what went wrong", () => {
    const { rerender } = render(<SalesChart />);
    expect(document.body.textContent).toBe("Loading sales…");
    hostSends({ result: summary("month", []) });
    rerender(<SalesChart />);
    expect(document.body.textContent).toBe("No sales in this date range.");
    hostSends({ toolError: "from is after to." });
    rerender(<SalesChart />);
    expect(document.body.textContent).toBe("from is after to.");
  });

  it("draws one column per month, as tall as its share of the best month", () => {
    hostSends({ result: summary("month", [{ month: "2025-01", orders: 1, revenue: 100 }, { month: "2025-02", orders: 2, revenue: 200 }]) });
    render(<SalesChart />);
    const [january, february] = [...document.querySelectorAll("rect.bar")].map((bar) => Number(bar.getAttribute("height")));
    expect(january).toBeGreaterThan(0);
    expect(january).toBeCloseTo(february / 2);
    expect(document.querySelector("g title")?.textContent).toBe(`2025-01: ${money.format(100)} (1 orders)`);
  });

  it("ranks products, and says when it shows only the first few", () => {
    hostSends({ result: summary("product", [{ product: "Green Tea", category: "Food", units: 5, revenue: 200 }, { product: "Stapler", category: "Office", units: 1, revenue: 100 }], 9) });
    render(<SalesChart />);
    expect(screen.getAllByRole("listitem").map((row) => row.textContent)).toEqual([`Green Tea${money.format(200)}`, `Stapler${money.format(100)}`]);
    expect(document.querySelector<HTMLElement>("li:last-child .rank-bar")?.style.width).toBe("50%");
    expect(document.body.textContent).toContain("top 2 of 9");
  });

  it("draws months without sales as empty columns, not as broken ones", () => {
    hostSends({ result: summary("month", [{ month: "2025-01", orders: 0, revenue: 0 }]) });
    render(<SalesChart />);
    expect(document.querySelector("rect.bar")?.getAttribute("height")).toBe("0");
  });
});
