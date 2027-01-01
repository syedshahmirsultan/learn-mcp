import { useEffect, useState } from "react";
import { Field, Form, Part } from "../parts";
import { amount, count } from "../shared/format";
import { countedAgo, productName, quantity } from "../shared/inventory";
import { tellModel, useToolCall } from "../shared/use-tool-call";
import { useWidget } from "../shared/use-widget";
import "./reorder-form.css";

// What open_reorder_form returns (src/inventory/reorder.ts).
interface Product {
  product_id: number;
  name: string;
  size: string;
  unit: string;
  on_hand: number;
  on_order: number;
  reorder_point: number | null;
  last_counted: string | null;
  low: boolean;
  unit_cost: number | null;
  pack_size: number;
  suggested: number | null;
}
interface Reorder {
  currency: string | null;
  supplier: { supplier_id: number; name: string; phone: string | null; visit_day: string | null; lead_days: number | null };
  suppliers: { supplier_id: number; name: string; low: number }[];
  products: Product[];
  lines: { product_id: number; quantity: number }[];
  drafts: string[];
  without_supplier: number;
}
// What save_draft_order returns, as far as it is used here.
interface Saved {
  order: { order_number: string; total: number; currency: string | null; lines: number; lines_without_cost: number };
}
/** The quantity is text while the user types: "1." is on its way to 1.5. */
interface Line {
  product_id: number;
  quantity: string;
}

const MAX_LINES = 50;
const valid = (q: string) => Number(q) > 0 && Number(q) <= 1_000_000;
const inWords = (drafts: string[]) => (drafts.length === 1 ? `${drafts[0]} is a draft to this supplier already.` : `${drafts.join(", ")} are drafts to this supplier already.`);

/**
 * What to buy from one supplier. open_reorder_form suggests the quantities and
 * saves nothing. "Save draft" calls save_draft_order through the host, as the
 * signed-in user. There is no way to PLACE an order here: that is a manager's
 * step, after the phone call.
 */
export function ReorderForm() {
  const { app, result, toolError, error } = useWidget<unknown, Reorder>("ReorderForm");
  const [form, setForm] = useState<Reorder | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [expected, setExpected] = useState("");
  const [saved, setSaved] = useState<Saved["order"] | null>(null);
  const suggestion = useToolCall<Reorder>(app);
  const saving = useToolCall<Saved>(app);

  const fill = (next: Reorder) => {
    setForm(next);
    setLines(next.lines.map((l) => ({ product_id: l.product_id, quantity: String(l.quantity) })));
    setExpected("");
    setSaved(null);
  };
  useEffect(() => {
    if (result) fill(result);
  }, [result]);

  if (error || toolError || !form) {
    return <Part kind="form" title="Reorder" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the reorder form…" />;
  }

  const { supplier, currency } = form;
  const another = (supplier_id: number) => suggestion.call("open_reorder_form", { supplier_id }, fill);

  if (saved) {
    return (
      <div className="form" role="status">
        <p>
          <strong>{saved.order_number} is saved as a draft</strong> for {supplier.name}: {count.format(saved.lines)} {saved.lines === 1 ? "product" : "products"}, {amount(saved.total, saved.currency)}
          {saved.lines_without_cost > 0 && ` without ${count.format(saved.lines_without_cost)} whose cost isn't known`}.
        </p>
        <p className="w-muted">
          Nothing is ordered yet. Phone the supplier{supplier.phone && ` on ${supplier.phone}`}. When they agree, a manager places {saved.order_number}.
        </p>
        <div className="actions">
          <button type="button" disabled={suggestion.busy} onClick={() => another(supplier.supplier_id)}>
            Write another
          </button>
        </div>
        {suggestion.failed && <p className="w-error" role="alert">{suggestion.failed}</p>}
      </div>
    );
  }

  const byId = new Map(form.products.map((p) => [p.product_id, p]));
  const used = new Set(lines.map((l) => l.product_id));
  const free = form.products.filter((p) => !used.has(p.product_id));
  const setLine = (i: number, change: Partial<Line>) => setLines((all) => all.map((l, j) => (j === i ? { ...l, ...change } : l)));
  const start = (p: Product) => String(p.suggested ?? p.pack_size);

  const costs = lines.map((l) => ({ cost: byId.get(l.product_id)?.unit_cost ?? null, quantity: Number(l.quantity) || 0 }));
  const total = costs.reduce((sum, c) => sum + (c.cost ?? 0) * c.quantity, 0);
  const unknown = costs.filter((c) => c.cost === null).length;

  const save = () =>
    saving.call(
      "save_draft_order",
      {
        supplier_id: supplier.supplier_id,
        ...(expected && { expected_on: expected }),
        lines: lines.map((l) => ({ product_id: l.product_id, quantity: Number(l.quantity) })),
      },
      ({ order }) => {
        setSaved(order);
        tellModel(app, `The user saved the draft order ${order.order_number} with the reorder form. It is saved, so don't save it again. It is not placed.`);
      },
    );

  return (
    <Form
      title="Reorder"
      note={[supplier.phone && `Phone ${supplier.phone}`, supplier.visit_day && `comes on ${supplier.visit_day[0].toUpperCase()}${supplier.visit_day.slice(1)}`, supplier.lead_days !== null && `delivers in ${supplier.lead_days} ${supplier.lead_days === 1 ? "day" : "days"}`].filter(Boolean).join(" · ") || undefined}
      onSubmit={save}
      submitLabel="Save draft"
      ready={app !== null && lines.length > 0 && lines.every((l) => valid(l.quantity)) && !suggestion.busy}
      saving={saving.busy}
      saveError={saving.failed ?? suggestion.failed}
    >
      <Field label="Supplier">
        <select value={supplier.supplier_id} disabled={suggestion.busy || saving.busy} onChange={(e) => another(Number(e.target.value))}>
          {form.suppliers.map((s) => (
            <option key={s.supplier_id} value={s.supplier_id}>
              {s.name}
              {s.low > 0 && ` (${s.low} low)`}
            </option>
          ))}
        </select>
      </Field>
      {form.drafts.length > 0 && <p className="notice">{inWords(form.drafts)} Check what is on it, so that nothing is ordered twice.</p>}

      {lines.length === 0 && <p className="w-muted">{form.products.length ? "Nothing from this supplier needs ordering. You can still add a product." : "No products are linked to this supplier yet."}</p>}
      <div className="reorder-lines">
        {lines.map((line, i) => {
          const p = byId.get(line.product_id)!;
          return (
            <div className="reorder-line" key={line.product_id}>
              <div className="reorder-product">
                <strong>{productName(p)}</strong>
                <span className="w-muted">
                  {quantity(p.on_hand, p.unit)} on hand, counted {countedAgo(p.last_counted).toLowerCase()}
                  {p.on_order > 0 && ` · ${count.format(p.on_order)} on order`}
                  {p.pack_size > 1 && ` · packs of ${count.format(p.pack_size)}`}
                </span>
              </div>
              <label className="reorder-quantity">
                <input type="number" min={0} max={1_000_000} step="any" required value={line.quantity} onChange={(e) => setLine(i, { quantity: e.target.value })} aria-label={`Quantity of ${productName(p)}`} />
                <span className="w-muted">{p.unit}</span>
              </label>
              <span className="reorder-cost">{p.unit_cost === null ? "No cost" : amount(p.unit_cost * (Number(line.quantity) || 0), currency)}</span>
              <button type="button" className="remove" onClick={() => setLines((all) => all.filter((_, j) => j !== i))} aria-label={`Remove ${productName(p)}`}>
                ×
              </button>
            </div>
          );
        })}
      </div>
      {free.length > 0 && lines.length < MAX_LINES && (
        <Field label="Add a product">
          <select
            value=""
            onChange={(e) => {
              const p = byId.get(Number(e.target.value));
              if (p) setLines((all) => [...all, { product_id: p.product_id, quantity: start(p) }]);
            }}
          >
            <option value="">Choose a product…</option>
            {free.map((p) => (
              <option key={p.product_id} value={p.product_id}>
                {productName(p)}
                {p.low && " (low)"}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Expected on (optional)">
        <input type="date" value={expected} onChange={(e) => setExpected(e.target.value)} />
      </Field>
      <p>
        Estimated total: <strong>{amount(total, currency)}</strong>
        {unknown > 0 && <span className="w-muted"> without {count.format(unknown)} whose cost isn't known</span>}
      </p>
      <p className="w-muted">Suggested quantities reach twice the reorder point, in full packs.</p>
      {form.without_supplier > 0 && (
        <p className="w-muted">
          {count.format(form.without_supplier)} low {form.without_supplier === 1 ? "product has" : "products have"} no supplier yet.
        </p>
      )}
    </Form>
  );
}
