import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult, updateModelContext } from "../shared/fake-host";
import { TaskStatus } from "./TaskStatus";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const report = {
  year: 2025, orders: 1, units: 2, revenue: 900,
  months: [{ month: "2025-12", orders: 1, units: 2, revenue: 900 }],
  top_products: [{ product: "Green Tea", category: "Food", units: 2, revenue: 900 }],
  top_customers: [{ customer: "Ayesha Khan", city: "Lahore", orders: 1, revenue: 900 }],
};
const base = { report_id: "r1", year: 2025, through_year: 2025, status: "running", finished: false, pages_done: 1, pages_total: 3, error: null, summary: null, report: null };
/** Built: as the MODEL gets it, with the summary only, and as the widget asks for it, with the report. */
const builtForModel = { ...base, status: "awaiting_approval", finished: true, pages_done: 3, summary: { revenue: 900 } };
const built = { ...builtForModel, report };
const stopped = { ...base, status: "failed", finished: true, error: "The database could not be reached." };

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const text = () => document.body.textContent;

describe("TaskStatus", () => {
  it("follows a report from its ID to the finished report, then stops asking", async () => {
    hostSends({ input: { year: 2025 }, result: { report_id: "r1" } });
    callServerTool.mockResolvedValueOnce(toolResult(base)).mockResolvedValue(toolResult(built));
    render(<TaskStatus />);
    await wait(0);
    expect(callServerTool).toHaveBeenLastCalledWith({ name: "get_report_status", arguments: { report_id: "r1", include_report: true } });
    expect(text()).toContain("1 of 3 pages");
    await wait(5_000);
    expect(text()).toContain("Waiting for approval");
    expect(screen.getByRole("heading", { name: "Top products" })).toBeTruthy();
    // The model hasn't heard that it is done, so it is told once.
    expect(updateModelContext).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(callServerTool).toHaveBeenCalledTimes(2);
  });

  it("never shows a finished report as if it were still being built, and gets it at once", async () => {
    hostSends({ result: builtForModel });
    callServerTool.mockResolvedValue(toolResult(built));
    render(<TaskStatus />);
    expect(text()).not.toContain("Add them up and save the report");
    await wait(0);
    expect(text()).toContain("Revenue by month");
    expect(callServerTool).toHaveBeenCalledTimes(1);
  });

  it("doesn't hammer the server when a finished report can't be fetched", async () => {
    hostSends({ result: builtForModel });
    callServerTool.mockResolvedValue(toolResult(builtForModel));
    render(<TaskStatus />);
    await wait(4_900);
    expect(callServerTool).toHaveBeenCalledTimes(1);
  });

  it("shows why a report stopped, and doesn't ask again", async () => {
    hostSends({ result: stopped });
    render(<TaskStatus />);
    await wait(60_000);
    expect(text()).toContain("Stopped. The database could not be reached.");
    expect(callServerTool).not.toHaveBeenCalled();
  });

  it("gives up after three failures and offers a button", async () => {
    hostSends({ result: base });
    callServerTool.mockResolvedValue(toolFailure("Too many calls."));
    render(<TaskStatus />);
    // One step at a time: each check schedules the next when it has its answer.
    for (let i = 0; i < 6; i++) await wait(5_000);
    expect(callServerTool).toHaveBeenCalledTimes(3);
    expect(text()).toContain("This stopped updating by itself.");
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });
});
