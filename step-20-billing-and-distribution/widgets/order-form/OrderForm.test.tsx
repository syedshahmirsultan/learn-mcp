import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { money } from "../shared/format";
import { callServerTool, hostSends, resetHost, toolFailure, toolResult, updateModelContext } from "../shared/fake-host";
import { OrderForm } from "./OrderForm";

vi.mock("../shared/use-widget", async () => (await import("../shared/fake-host")).fakeUseWidget);

beforeEach(() => {
  cleanup();
  resetHost();
});

const EMAIL = "ayesha@khanstationers.pk";
const options = (prefill: object = { customerEmail: null, items: [] }) => ({
  customers: [{ name: "Ayesha Khan", email: EMAIL, city: "Lahore" }],
  products: [{ name: "Green Tea", category: "Food", list_price: 450 }],
  truncated: false,
  prefill,
});
const ready = options({ customerEmail: EMAIL, items: [{ product: "Green Tea", quantity: 2 }] });
const ORDER = { customerEmail: EMAIL, items: [{ product: "Green Tea", quantity: 2 }] };
const QUESTION = { confirmation_required: true, summary: "Record 2 x Green Tea?", confirmation_token: "token-1" };
const SAVED = { order_no: "SO-1120", order_date: "2026-12-28", customer: "Ayesha Khan", lines: [{ product: "Green Tea", quantity: 2, unit_price: 450, line_total: 900 }], total: 900 };
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("OrderForm", () => {
  it("starts with what the user already said, and adds up the list prices", () => {
    hostSends({ result: ready });
    render(<OrderForm />);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Customer" }).value).toBe(EMAIL);
    expect(document.querySelector(".estimate strong")?.textContent).toBe(money.format(900));
    expect(button("Create order").disabled).toBe(false);
  });

  it("can't be sent without a customer and a product", () => {
    hostSends({ result: options() });
    render(<OrderForm />);
    expect(button("Create order").disabled).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Customer" }), { target: { value: EMAIL } });
    expect(button("Create order").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Product 1"), { target: { value: "Green Tea" } });
    expect(button("Create order").disabled).toBe(false);
  });

  it("lists the products in a real drop-down, and finds one in other capitals", () => {
    hostSends({ result: options({ customerEmail: EMAIL, items: [{ product: "green tea", quantity: 1 }] }) });
    render(<OrderForm />);
    const product = screen.getByRole<HTMLSelectElement>("combobox", { name: "Product 1" });
    expect(product.tagName).toBe("SELECT");
    expect(product.value).toBe("Green Tea");
    expect(screen.getByRole("option", { name: /^Green Tea · / })).toBeTruthy();
  });

  it("keeps a product it doesn't know in sight, and lets the user type when the list is cut short", () => {
    hostSends({ result: options({ customerEmail: EMAIL, items: [{ product: "Purple Tea", quantity: 1 }] }) });
    const { unmount } = render(<OrderForm />);
    expect(screen.getByLabelText<HTMLSelectElement>("Product 1").value).toBe("Purple Tea");
    unmount();
    hostSends({ result: { ...ready, truncated: true } });
    render(<OrderForm />);
    expect(screen.getByLabelText("Product 1").tagName).toBe("INPUT");
  });

  it("asks before it saves, then sends the same order with the token, and tells the model", async () => {
    hostSends({ result: ready });
    callServerTool.mockResolvedValueOnce(toolResult(QUESTION)).mockResolvedValueOnce(toolResult(SAVED));
    render(<OrderForm />);
    fireEvent.click(button("Create order"));
    await screen.findByText("Record 2 x Green Tea?");
    expect(document.body.textContent).not.toContain("recorded");

    fireEvent.click(button("Confirm order"));
    await screen.findByText("Order SO-1120 recorded");
    expect(callServerTool.mock.calls).toEqual([
      [{ name: "create_order", arguments: ORDER }],
      [{ name: "create_order", arguments: { ...ORDER, confirmation_token: "token-1" } }],
    ]);
    expect(updateModelContext.mock.calls[0][0].content[0].text).toContain("don't create it again");
  });

  it("Go back saves nothing and keeps what was filled in", async () => {
    hostSends({ result: ready });
    callServerTool.mockResolvedValue(toolResult(QUESTION));
    render(<OrderForm />);
    fireEvent.click(button("Create order"));
    fireEvent.click(await screen.findByRole("button", { name: "Go back" }));
    expect(screen.getByLabelText<HTMLInputElement>("Product 1").value).toBe("Green Tea");
    expect(callServerTool).toHaveBeenCalledTimes(1);
  });

  it("doesn't show raw JSON when the app throws the server's answer", async () => {
    hostSends({ result: ready });
    callServerTool.mockRejectedValue(new Error('{"detail":"Error code: INVALID_ARGUMENT; v1.secret-looking-token"}'));
    render(<OrderForm />);
    fireEvent.click(button("Create order"));
    await screen.findByText(/Check your latest orders/);
    expect(document.body.textContent).not.toContain("INVALID_ARGUMENT");
    expect(button("Create order").disabled).toBe(false);
  });

  it("shows the server's reason when the order is refused, and lets the user try again", async () => {
    hostSends({ result: ready });
    callServerTool.mockResolvedValue(toolFailure("No product named Green Tea."));
    render(<OrderForm />);
    fireEvent.click(button("Create order"));
    await screen.findByText("No product named Green Tea.");
    expect(button("Create order").disabled).toBe(false);
    expect(updateModelContext).not.toHaveBeenCalled();
  });
});
