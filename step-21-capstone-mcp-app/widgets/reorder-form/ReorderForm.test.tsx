import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult, updateModelContext } from "../shared/fake-host";
import { ReorderForm } from "./ReorderForm";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const product = (product_id: number, name: string, more: object = {}) => ({
  product_id, name, size: "", unit: "piece", on_hand: 1, on_order: 0, reorder_point: 6, last_counted: null, low: true, unit_cost: 100, pack_size: 1, suggested: 11, ...more,
});
const form = (more: object = {}) => ({
  currency: "PKR",
  supplier: { supplier_id: 5, name: "Noor", phone: "000-1", visit_day: "tuesday", lead_days: 1 },
  suppliers: [{ supplier_id: 5, name: "Noor", low: 2 }, { supplier_id: 6, name: "Chaman", low: 0 }],
  products: [product(1, "Soap"), product(2, "Spray", { unit_cost: null }), product(3, "Pens", { low: false, suggested: null, pack_size: 10 })],
  lines: [{ product_id: 1, quantity: 11 }, { product_id: 2, quantity: 12 }],
  drafts: [],
  without_supplier: 0,
  ...more,
});
const SAVED = { order: { order_number: "PO-1005", total: 500, currency: "PKR", lines: 1, lines_without_cost: 0 } };
const text = () => document.body.textContent!.replaceAll("\u00a0", " ");
const quantityOf = (name: string) => screen.getByRole<HTMLInputElement>("spinbutton", { name: `Quantity of ${name}` });
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save draft" });
const click = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));

describe("ReorderForm", () => {
  it("starts with the suggestion, the phone number, and a total that says what it leaves out", () => {
    hostSends({ result: form({ drafts: ["PO-1003"] }) });
    render(<ReorderForm />);
    expect(quantityOf("Soap").value).toBe("11");
    expect(text()).toContain("Phone 000-1 · comes on Tuesday · delivers in 1 day");
    expect(text()).toContain("PKR 1,100.00 without 1 whose cost isn't known");
    expect(text()).toContain("PO-1003 is a draft to this supplier already.");
  });

  it("saves exactly what the user left on the form, as a draft, and tells the model", async () => {
    hostSends({ result: form() });
    callServerTool.mockResolvedValue(toolResult(SAVED));
    render(<ReorderForm />);
    fireEvent.change(quantityOf("Soap"), { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Spray" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Add a product" }), { target: { value: "3" } });
    expect(quantityOf("Pens").value).toBe("10"); // one pack
    await click("Save draft");
    expect(callServerTool.mock.calls).toEqual([[{ name: "save_draft_order", arguments: { supplier_id: 5, lines: [{ product_id: 1, quantity: 2.5 }, { product_id: 3, quantity: 10 }] } }]]);
    expect(text()).toContain("PO-1005 is saved as a draft");
    expect(text()).toContain("Nothing is ordered yet.");
    expect(updateModelContext.mock.calls[0][0].content[0].text).toContain("PO-1005");
  });

  it("can't place an order: there is no such button, before or after saving", async () => {
    hostSends({ result: form() });
    callServerTool.mockResolvedValue(toolResult(SAVED));
    render(<ReorderForm />);
    expect(screen.queryByRole("button", { name: /place/i })).toBeNull();
    await click("Save draft");
    expect(screen.queryByRole("button", { name: /place/i })).toBeNull();
  });

  it("can't be saved empty, or with a quantity of nothing", () => {
    hostSends({ result: form() });
    render(<ReorderForm />);
    fireEvent.change(quantityOf("Soap"), { target: { value: "" } });
    expect(save().disabled).toBe(true);
    fireEvent.change(quantityOf("Soap"), { target: { value: "1" } });
    expect(save().disabled).toBe(false);
    for (const name of ["Soap", "Spray"]) fireEvent.click(screen.getByRole("button", { name: `Remove ${name}` }));
    expect(save().disabled).toBe(true);
  });

  it("another supplier brings a new suggestion from the server", async () => {
    hostSends({ result: form() });
    callServerTool.mockResolvedValue(toolResult(form({ supplier: { supplier_id: 6, name: "Chaman", phone: null, visit_day: null, lead_days: null }, products: [], lines: [] })));
    render(<ReorderForm />);
    await act(async () => void fireEvent.change(screen.getByRole("combobox", { name: "Supplier" }), { target: { value: "6" } }));
    expect(callServerTool).toHaveBeenCalledWith({ name: "open_reorder_form", arguments: { supplier_id: 6 } });
    expect(text()).toContain("No products are linked to this supplier yet.");
  });

  it("keeps what was filled in when saving fails", async () => {
    hostSends({ result: form() });
    callServerTool.mockResolvedValue(toolFailure("expected_on is in the past."));
    render(<ReorderForm />);
    fireEvent.change(quantityOf("Soap"), { target: { value: "7" } });
    await click("Save draft");
    expect(text()).toContain("expected_on is in the past.");
    expect(quantityOf("Soap").value).toBe("7");
  });
});
