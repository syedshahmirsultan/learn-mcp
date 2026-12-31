import { useEffect, useMemo, useState } from "react";
import { Confirm, Field, Form, Part } from "../parts";
import { money } from "../shared/format";
import { Recorded } from "../shared/Recorded";
import { useConfirmedCall } from "../shared/use-confirmed-call";
import { useWidget } from "../shared/use-widget";

// What open_order_form returns as structuredContent (src/tools/open-order-form.ts).
interface FormOptions {
  customers: { name: string; email: string; city: string }[];
  products: { name: string; category: string; list_price: number }[];
  truncated: boolean;
  prefill: { customerEmail: string | null; items: { product: string; quantity: number }[] };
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
 * create_order through the host, as the signed-in user, and the server asks
 * before it saves (shared/use-confirmed-call.ts). The widget can't reach the
 * server or any other origin by itself: the iframe's sandbox and CSP block it.
 */
export function OrderForm() {
  const { app, result, toolError, error } = useWidget<unknown, FormOptions>("OrderForm");
  const [customerEmail, setCustomerEmail] = useState("");
  const [lines, setLines] = useState<Line[]>([{ product: "", quantity: 1 }]);
  const order = useConfirmedCall(app, "create_order", (o) => `The user recorded order ${o.order_no} with the order form: ${o.customer}, ${o.order_date}, total ${o.total}. It is saved; don't create it again.`);

  // open_order_form's result fills the form: what the user already said, if anything.
  useEffect(() => {
    if (!result) return;
    setCustomerEmail(result.prefill.customerEmail ?? "");
    setLines(result.prefill.items.length ? result.prefill.items : [{ product: "", quantity: 1 }]);
    order.reset();
    // Only a new result from the host may refill the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const prices = useMemo(
    () => new Map((result?.products ?? []).map((p) => [p.name.toLowerCase(), p.list_price])),
    [result],
  );
  const estimate = lines.reduce((sum, l) => sum + (prices.get(l.product.toLowerCase()) ?? 0) * l.quantity, 0);

  if (error || toolError || !result) {
    return <Part kind="form" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the order form…" />;
  }
  if (result.products.length === 0) return <Part kind="form" empty="This company has no products yet." />;

  if (order.saved) {
    return (
      <Recorded order={order.saved}>
        <button type="button" onClick={order.reset}>
          Record another order
        </button>
      </Recorded>
    );
  }

  const setLine = (i: number, change: Partial<Line>) =>
    setLines((all) => all.map((l, j) => (j === i ? { ...l, ...change } : l)));

  const submit = () => order.send({ customerEmail: customerEmail.trim(), items: lines.filter((l) => l.product.trim()) });

  if (order.question !== null) {
    return <Confirm summary={order.question} confirmLabel="Confirm order" onConfirm={order.confirm} onBack={order.back} saving={order.saving} saveError={order.saveError} />;
  }

  const ready = customerEmail.trim() !== "" && lines.some((l) => l.product.trim() !== "");

  return (
    <Form onSubmit={submit} submitLabel="Create order" ready={ready && app !== null} saving={order.saving} saveError={order.saveError}>
      <Field label="Customer">
        <select value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} required>
          <option value="">Choose a customer…</option>
          {result.customers.map((c) => (
            <option key={c.email} value={c.email}>
              {c.name} ({c.city}) · {c.email}
            </option>
          ))}
        </select>
      </Field>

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
    </Form>
  );
}
