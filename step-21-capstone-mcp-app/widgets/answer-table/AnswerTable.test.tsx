import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hostSends, resetHost } from "../shared/fake-host";
import { money } from "../shared/format";
import { AnswerTable } from "./AnswerTable";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});
const cells = () => screen.getAllByRole("cell").map((c) => c.textContent);

describe("AnswerTable", () => {
  it("lists the customers who stopped ordering, also one who never ordered", () => {
    hostSends({ result: { title: "Customers who stopped ordering", year: null, rows: [{ customer: "Nida", city: "Multan", last_order: null, days_before_latest_order: null }, { customer: "Omar", city: "Karachi", last_order: "2025-03-01", days_before_latest_order: 304 }] } });
    render(<AnswerTable />);
    expect(cells()).toEqual(["Nida", "Multan", "never", "—", "Omar", "Karachi", "2025-03-01", "304"]);
    expect(screen.getByRole("columnheader", { name: "Days quiet" })).toBeTruthy();
  });

  it("writes money, counts and shares each in their own way", () => {
    hostSends({ result: { title: "Revenue by category", year: 2025, rows: [{ category: "Tea", units: 1200, revenue: 1200, share_pct: 41.5 }] } });
    render(<AnswerTable />);
    expect(cells()).toEqual(["Tea", (1200).toLocaleString(), money.format(1200), "41.5%"]);
    expect(screen.getByRole("heading").textContent).toBe("Revenue by category, 2025");
  });

  it("says so when there is no answer", () => {
    hostSends({ result: { title: "Products whose price changed", year: null, rows: [] } });
    render(<AnswerTable />);
    expect(document.body.textContent).toContain("No results for this question.");
  });
});
