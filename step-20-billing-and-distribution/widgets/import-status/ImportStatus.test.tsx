import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult } from "../shared/fake-host";
import { ImportStatus } from "./ImportStatus";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

const running = { import_id: "i1", started_at: "2026-12-30T10:00:00Z", status: "running", finished: false, refused_reason: null, total_rows: 10, rows_done: 4, rows_failed: 0, rows_waiting: 6, failures: [], other_failures: 0 };
const finished = { ...running, status: "finished", finished: true, rows_done: 7, rows_failed: 3, rows_waiting: 0, failures: [{ reason: "No customer nobody@nowhere.pk", count: 3, rows: [3, 5] }] };
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const text = () => document.body.textContent;

describe("ImportStatus", () => {
  it("follows THIS import until it is finished, shows why rows failed, then stops asking", async () => {
    hostSends({ result: running });
    callServerTool.mockResolvedValue(toolResult(finished));
    render(<ImportStatus />);
    expect(text()).toContain("4 of 10");
    await wait(10_000);
    expect(callServerTool.mock.calls).toEqual([[{ name: "get_import_status", arguments: { import_id: "i1" } }]]);
    expect(text()).toContain("Finished");
    expect(text()).toContain("No customer nobody@nowhere.pk");
    expect(text()).toContain("3, 5 and 1 more");
    await wait(60_000);
    expect(callServerTool).toHaveBeenCalledTimes(1);
  });

  it("says why an import was stopped, and what was never imported", async () => {
    hostSends({ result: { ...running, status: "refused", finished: true, refused_reason: "Its owner is no longer an admin." } });
    render(<ImportStatus />);
    await wait(60_000);
    expect(text()).toContain("Its owner is no longer an admin.");
    expect(text()).toContain("Not imported");
    expect(callServerTool).not.toHaveBeenCalled();
  });

  it("gives up after three failures, keeps the numbers and offers a button", async () => {
    hostSends({ result: running });
    callServerTool.mockResolvedValue(toolFailure("Too many calls."));
    render(<ImportStatus />);
    for (let i = 0; i < 6; i++) await wait(10_000);
    expect(callServerTool).toHaveBeenCalledTimes(3);
    expect(text()).toContain("4 of 10");
    expect(screen.getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("stops asking after five minutes of an import that never ends", async () => {
    hostSends({ result: running });
    callServerTool.mockResolvedValue(toolResult(running));
    render(<ImportStatus />);
    for (let i = 0; i < 40; i++) await wait(10_000);
    expect(callServerTool).toHaveBeenCalledTimes(30);
  });
});
