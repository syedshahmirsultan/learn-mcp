import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost } from "../shared/fake-host";
import { PlanUsage } from "./PlanUsage";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const plan = {
  plan: "free",
  plan_name: "Free",
  month: "2027-01",
  resets_on: "2027-02-01",
  usage: [{ kind: "toolCalls", used: 40, limit: 100 }],
  ends_on: null,
  payment_failed: false,
};
const text = () => document.body.textContent;

describe("PlanUsage", () => {
  it("shows the plan, and its limit with a bar", () => {
    hostSends({ result: plan });
    render(<PlanUsage />);
    expect(text()).toContain("Free");
    expect(text()).toContain("of 100, 60 left");
    expect(screen.getByRole("progressbar", { name: "Tool calls" }).getAttribute("aria-valuenow")).toBe("40");
  });

  it("says when a limit is used up", () => {
    hostSends({ result: { ...plan, usage: [{ kind: "toolCalls", used: 100, limit: 100 }] } });
    render(<PlanUsage />);
    expect(text()).toContain("All 100 used");
  });

  it("has nothing to buy in it: no price, link, button or field, and it calls no tool", () => {
    hostSends({ result: { ...plan, usage: plan.usage.map((u) => ({ ...u, used: u.limit })) } });
    render(<PlanUsage />);
    expect(document.querySelectorAll("a, button, input, form, iframe")).toHaveLength(0);
    expect(text()).not.toMatch(/\$|upgrade|stripe|https?:/i);
    expect(callServerTool).not.toHaveBeenCalled();
  });

  it("says when the plan ends, and when a payment failed", () => {
    hostSends({ result: { ...plan, plan_name: "Pro", ends_on: "2027-01-31", payment_failed: true } });
    render(<PlanUsage />);
    expect(text()).toContain("This plan was cancelled");
    expect(text()).toContain("The last payment failed");
  });

  it("shows the tool's error", () => {
    hostSends({ toolError: "The plan could not be read." });
    render(<PlanUsage />);
    expect(screen.getByRole("alert").textContent).toBe("The plan could not be read.");
  });
});
