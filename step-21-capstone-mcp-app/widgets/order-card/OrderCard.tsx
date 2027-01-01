import { useEffect, useState } from "react";
import { Confirm, Field, Form, Part, Table, type Column } from "../parts";
import { amount, count } from "../shared/format";
import { day, productName, quantity, stateName } from "../shared/inventory";
import { tellModel, useToolCall } from "../shared/use-tool-call";
import { useWidget } from "../shared/use-widget";
import "./order-card.css";

// What the tools about one order return (src/tools/show-purchase-order.ts).
interface Item {
  product_id: number;
  name: string;
  size: string;
  unit: string;
  quantity: number;
  unit_cost: number | null;
  received: number;
  outstanding: number;
}
interface Order {
  order_number: string;
  state: string;
  late: boolean;
  supplier: string;
  supplier_phone: string | null;
  expected_on: string | null;
  notes: string | null;
  currency: string | null;
  total: number;
  lines_without_cost: number;
  items: Item[];
}
type Action = "receive" | "place" | "cancel";
interface Card {
  order: Order;
  actions: Action[];
}
/** place_purchase_order and cancel_purchase_order may ask first. */
type Result = Card | { confirmation_required: true; summary: string };

const DONE: Record<Action, string> = { receive: "The delivery is recorded and added to the stock.", place: "The order is placed.", cancel: "The order is cancelled." };
const FOR_MODEL: Record<Action, string> = { receive: "recorded a delivery for", place: "placed", cancel: "cancelled" };

/** One purchase order, and what this user may do with it. The server decides that, and checks it again on every call. */
export function OrderCard() {
  const { app, result, toolError, error } = useWidget<unknown, Result>("OrderCard");
  const [card, setCard] = useState<Card | null>(null);
  const [came, setCame] = useState<Record<number, string> | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const calls = useToolCall<Card>(app);

  useEffect(() => {
    if (!result || "confirmation_required" in result) return;
    setCard(result);
    setCame(null);
    setDone(null);
  }, [result]);

  if (error || toolError) return <Part kind="card" title="Purchase order" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} />;
  if (result && "confirmation_required" in result) {
    // The model made this call, and the app asks the question in the chat. Answering here as well would be a second yes.
    return (
      <Part kind="card" title="Waiting for your answer in the chat">
        <p className="summary">{result.summary}</p>
      </Part>
    );
  }
  if (!card) return <Part kind="card" title="Purchase order" loading="Loading the order…" />;

  const { order, actions } = card;
  const run = (action: Action, tool: string, args: object = {}) => {
    setDone(null);
    calls.call(tool, { order_number: order.order_number, ...args }, (next) => {
      setCard(next);
      setCame(null);
      setDone(DONE[action]);
      tellModel(app, `The user ${FOR_MODEL[action]} ${next.order.order_number} on the order card. It is done, so don't do it again. The order is now ${next.order.state.replaceAll("_", " ")}.`);
    });
  };

  if (calls.question !== null) {
    return <Confirm summary={calls.question} confirmLabel="Yes, go ahead" onConfirm={calls.confirm} onBack={calls.back} saving={calls.busy} saveError={calls.failed} />;
  }

  const open = order.items.filter((i) => i.outstanding > 0);
  if (came) {
    const lines = open.map((i) => ({ product_id: i.product_id, quantity: Number(came[i.product_id] || 0), most: i.outstanding }));
    const back = () => {
      calls.back();
      setCame(null);
    };
    return (
      <Form
        title={`What came for ${order.order_number}?`}
        note="Change a quantity if not everything came. Enter 0 for what is missing."
        onSubmit={() => run("receive", "receive_delivery", { lines: lines.filter((l) => l.quantity > 0).map(({ product_id, quantity }) => ({ product_id, quantity })) })}
        submitLabel="Add to stock"
        ready={lines.some((l) => l.quantity > 0) && lines.every((l) => l.quantity >= 0 && l.quantity <= l.most)}
        saving={calls.busy}
        saveError={calls.failed}
        onBack={back}
      >
        {open.map((i) => (
          <Field key={i.product_id} label={`${productName(i)}: ${quantity(i.outstanding, i.unit)} to come`}>
            <input type="number" min={0} max={i.outstanding} step="any" value={came[i.product_id]} onChange={(e) => setCame({ ...came, [i.product_id]: e.target.value })} />
          </Field>
        ))}
      </Form>
    );
  }

  const columns: Column<Item>[] = [
    { header: "Product", cell: productName },
    { header: "Ordered", cell: (i) => quantity(i.quantity, i.unit), number: true },
    ...(order.state === "draft" ? [] : [{ header: "Received", cell: (i: Item) => count.format(i.received), number: true }]),
    { header: "Unit cost", cell: (i) => (i.unit_cost === null ? "Not known" : amount(i.unit_cost, order.currency)), number: true, hide: "phone" },
  ];
  return (
    <Part kind="card" title={order.order_number} badge={stateName(order)}>
      <dl className="facts">
        <dt>Supplier</dt>
        <dd>
          {order.supplier}
          {order.supplier_phone && `, ${order.supplier_phone}`}
        </dd>
        <dt>Expected</dt>
        <dd>{order.expected_on ? day(order.expected_on) : "No day given"}</dd>
        {order.notes && (
          <>
            <dt>Notes</dt>
            <dd>{order.notes}</dd>
          </>
        )}
      </dl>
      <Table columns={columns} rows={order.items} rowKey={(i) => String(i.product_id)} />
      <p>
        Total <strong>{amount(order.total, order.currency)}</strong>
        {order.lines_without_cost > 0 && <span className="w-muted"> without {count.format(order.lines_without_cost)} whose cost isn't known</span>}
      </p>
      {done && <p role="status">{done}</p>}
      {calls.failed && <p className="w-error" role="alert">{calls.failed}</p>}
      {order.state === "draft" && <p className="w-muted">{actions.includes("place") ? "Phone the supplier first. Placing records that they agreed; the app doesn't contact them." : "A manager places this order after the supplier has agreed."}</p>}
      {actions.length > 0 && (
        <div className="actions">
          {actions.includes("receive") && (
            <button type="button" className="primary" disabled={calls.busy} onClick={() => setCame(Object.fromEntries(open.map((i) => [i.product_id, String(i.outstanding)])))}>
              Receive delivery
            </button>
          )}
          {actions.includes("place") && (
            <button type="button" className="primary" disabled={calls.busy} onClick={() => run("place", "place_purchase_order")}>
              Place order
            </button>
          )}
          {actions.includes("cancel") && (
            <button type="button" disabled={calls.busy} onClick={() => run("cancel", "cancel_purchase_order")}>
              Cancel order
            </button>
          )}
        </div>
      )}
    </Part>
  );
}
