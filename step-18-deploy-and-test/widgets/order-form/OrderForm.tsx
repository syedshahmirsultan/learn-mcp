import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useWidget } from "../shared/use-widget";
import { count, money, resultText } from "../shared/format";

// What open_order_form returns as structuredContent (src/tools/open-order-form.ts).
interface FormOptions {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; category: string; list_price: number }[];
  truncated: boolean;
  prefill: { customerEmail: string | null; items: { product: string; quantity: number }[] };
}
// What create_order returns (src/tools/create-order.ts).
interface CreatedOrder {
  order_no: string;
  order_date: string;
  customer: string;
  lines: { product: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
}
// What create_order returns instead when it needs a confirmation and the
// client has no forms of its own (src/confirm).
interface NeedsConfirmation {
  confirmation_required: true;
  summary: string;
  confirmation_token: string;
}
interface Line {
  product: string;
  quantity: number;
}

/**
 * Picks one product. A real drop-down, like the customer's: Claude Desktop
 * doesn't open the suggestions of a text field (<datalist>). Only a company
 * with more products than the form lists gets a text field, to type the rest.
 */
function ProductField({ label, value, products, canType, onChange }: {
  label: string;
  value: string;
  products: FormOptions["products"];
  canType: boolean;
  onChange: (product: string) => void;
}) {
  if (canType) {
    return <input placeholder="Product name" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} />;
  }
  // The model may have passed a name in other capitals, or one we don't have.
  // Keep an unknown one in sight, so that the server can say what is wrong.
  const known = products.find((p) => p.name.toLowerCase() === value.toLowerCase());
  return (
    <select value={known?.name ?? value} onChange={(e) => onChange(e.target.value)} aria-label={label}>
      <option value="">Choose a product…</option>
      {value && !known && <option value={value}>{value} (not in the list)</option>}
      {products.map((p) => (
        <option key={p.name} value={p.name}>
          {p.name} · {money.format(p.list_price)}
        </option>
      ))}
    </select>
  );
}

/**
 * A form to record one order. open_order_form fills it (customers, products,
 * anything the user already said); it saves nothing. "Create order" calls
 * create_order BACK THROUGH THE HOST:
 *
 *   widget --app.callServerTool--> host --tools/call--> this MCP server
 *
 * The host sends the call to the server on the user's own connection (their
 * token), so it runs as the signed-in user and their company, exactly like a
 * call the model makes, with the same Zod checks and row-level security. The
 * widget can't reach the server or any other origin by itself: the iframe's
 * sandbox and CSP block it. The host may also ask the user to approve the call.
 */
export function OrderForm() {
  const { app, result, toolError, error } = useWidget<unknown, FormOptions>("OrderForm");
  const [customerEmail, setCustomerEmail] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);
  // The order waiting for a yes: the exact arguments, because the token is only good for those.
  const [pending, setPending] = useState<{ order: object; summary: string; token: string } | null>(null);

  // open_order_form's result fills the form: what the user already said, if anything.
  useEffect(() => {
    if (!result) return;
    setCustomerEmail(result.prefill.customerEmail ?? "");
    setLines(result.prefill.items.length ? result.prefill.items : [{ product: "", quantity: 1 }]);
    setCreated(null);
    setPending(null);
    setSaveError(null);
  }, [result]);

  const prices = useMemo(
    () => new Map((result?.products ?? []).map((p) => [p.name.toLowerCase(), p.list_price])),
    [result],
  );
  const estimate = lines.reduce((sum, l) => sum + (prices.get(l.product.toLowerCase()) ?? 0) * l.quantity, 0);

  if (error) return <p className="w-error">Couldn't connect to the chat: {error.message}</p>;
  if (toolError) return <p className="w-error">{toolError}</p>;
  if (!result) return <p className="w-muted">Loading the order form…</p>;
  if (result.products.length === 0) return <p className="w-muted">This company has no products yet.</p>;

  if (created) {
    return (
      <div className="order-done">
        <p>
          <strong>Order {created.order_no} recorded</strong> for {created.customer} on {created.order_date}, total{" "}
          <strong>{money.format(created.total)}</strong>.
        </p>
        <ul className="w-muted">
          {created.lines.map((l) => (
            <li key={l.product}>
              {count.format(l.quantity)} × {l.product} at {money.format(l.unit_price)}
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => setCreated(null)}>
          Record another order
        </button>
      </div>
    );
  }

  const setLine = (i: number, change: Partial<Line>) =>
    setLines((all) => all.map((l, j) => (j === i ? { ...l, ...change } : l)));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send({ customerEmail: customerEmail.trim(), items: lines.filter((l) => l.product.trim()) });
  };

  async function send(order: object, confirmation_token?: string) {
    if (!app) return;
    setSaving(true);
    setSaveError(null);
    try {
      // The call back through the host. Same name and arguments the model
      // would send; the server validates them exactly the same way.
      const res = await app.callServerTool({
        name: "create_order",
        arguments: { ...order, ...(confirmation_token && { confirmation_token }) },
      });
      const question = res.structuredContent as unknown as NeedsConfirmation | undefined;
      if (question?.confirmation_required) {
        setPending({ order, summary: question.summary, token: question.confirmation_token });
        return;
      }
      setPending(null);
      if (res.isError || !res.structuredContent) {
        setSaveError(resultText(res, "The order couldn't be saved."));
        return;
      }
      const saved = res.structuredContent as unknown as CreatedOrder;
      setCreated(saved);
      // Tell the model quietly (no chat message), so it knows the order
      // exists if the user asks about it next. Best effort: some hosts don't
      // support it yet (ChatGPT mobile has answered "method not found"), and
      // the order is already saved, so a failure here must not look like one.
      app
        .updateModelContext({
          content: [
            {
              type: "text",
              text: `The user recorded order ${saved.order_no} with the order form: ${saved.customer}, ${saved.order_date}, total ${saved.total}. It is saved; don't create it again.`,
            },
          ],
        })
        .catch(() => {});
    } catch (err) {
      // The call itself failed, or this app throws the server's refusals
      // (ChatGPT does, as raw JSON that nobody should have to read).
      const reason = err instanceof Error ? err.message : String(err);
      setSaveError(
        reason.trim().startsWith("{")
          ? "The app couldn't complete this. Check your latest orders in the chat before you try again."
          : reason,
      );
    } finally {
      setSaving(false);
    }
  }

  if (pending) {
    return (
      <div className="order-done">
        <p style={{ whiteSpace: "pre-line" }}>{pending.summary}</p>
        {saveError && <p className="w-error">{saveError}</p>}
        <button type="button" className="primary" onClick={() => void send(pending.order, pending.token)} disabled={saving}>
          {saving ? "Saving…" : "Confirm order"}
        </button>{" "}
        <button type="button" onClick={() => setPending(null)} disabled={saving}>
          Go back
        </button>
      </div>
    );
  }

  const ready = customerEmail.trim() !== "" && lines.some((l) => l.product.trim() !== "");

  return (
    <form className="order-form" onSubmit={submit}>
      <label className="field">
        <span>Customer</span>
        <select value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} required>
          <option value="">Choose a customer…</option>
          {result.customers.map((c) => (
            <option key={c.email} value={c.email}>
              {c.name} ({c.city}) · {c.email}
            </option>
          ))}
        </select>
      </label>

      <div className="lines">
        {lines.map((line, i) => (
          <div className="line" key={i}>
            <ProductField
              label={`Product ${i + 1}`}
              value={line.product}
              products={result.products}
              canType={result.truncated}
              onChange={(product) => setLine(i, { product })}
            />
            <input
              type="number"
              min={1}
              max={10000}
              value={line.quantity}
              onChange={(e) => setLine(i, { quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
              aria-label={`Quantity ${i + 1}`}
            />
            <button
              type="button"
              className="remove"
              onClick={() => setLines((all) => all.filter((_, j) => j !== i))}
              disabled={lines.length === 1}
              aria-label={`Remove line ${i + 1}`}
            >
              ×
            </button>
          </div>
        ))}
        <button type="button" onClick={() => setLines((all) => [...all, { product: "", quantity: 1 }])} disabled={lines.length >= 20}>
          Add a product
        </button>
      </div>

      <p className="estimate">
        Estimated total at list prices: <strong>{money.format(estimate)}</strong>
        <span className="w-muted"> (the server sets the final prices)</span>
      </p>
      {result.truncated && <p className="w-muted">This company has more customers or products than this form lists. Type each product's exact name.</p>}
      {saveError && <p className="w-error">{saveError}</p>}
      <button type="submit" className="primary" disabled={!ready || saving || !app}>
        {saving ? "Saving…" : "Create order"}
      </button>
    </form>
  );
}
