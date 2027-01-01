import { useEffect } from "react";
import { Confirm, Form, Part, Table, type Column } from "../parts";
import { count } from "../shared/format";
import { Recorded } from "../shared/Recorded";
import { useConfirmedCall } from "../shared/use-confirmed-call";
import { useWidget } from "../shared/use-widget";

// What view_draft returns (src/tools/draft.ts).
interface Draft {
  has_draft: boolean;
  customerEmail: string | null;
  orderDate: string | null;
  items: { product: string; quantity: number }[];
  ready_to_submit: boolean;
}

const COLUMNS: Column<Draft["items"][number]>[] = [
  { header: "Product", cell: (i) => i.product },
  { header: "Quantity", cell: (i) => count.format(i.quantity), number: true },
];

/**
 * The user's draft order, to check before it is submitted. Submit calls
 * submit_draft, NOT create_order with these lines: the server then knows it is
 * this draft and never records it twice. The server submits the draft as it is
 * at that moment, and asks first, so an old copy of this widget can't save
 * something the user hasn't seen.
 */
export function DraftSummary() {
  const { app, result, toolError, error } = useWidget<unknown, Draft>("DraftSummary");
  const order = useConfirmedCall(app, "submit_draft", (o) => `The user submitted their draft order: it is order ${o.order_no} for ${o.customer}, ${o.order_date}, total ${o.total}. It is saved; don't submit or create it again.`);

  // A new view_draft starts over. Only a new result from the host may do that.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => order.reset(), [result]);

  if (error || toolError || !result) {
    return <Part kind="form" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the draft…" />;
  }
  if (order.saved) return <Recorded order={order.saved} />;
  if (!result.has_draft) return <Part kind="form" empty="You have no draft order." />;
  if (order.question !== null) {
    return <Confirm summary={order.question} confirmLabel="Submit order" onConfirm={order.confirm} onBack={order.back} saving={order.saving} saveError={order.saveError} />;
  }

  const missing = [!result.customerEmail && "a customer", !result.items.length && "at least one product"].filter(Boolean).join(" and ");
  return (
    <Form title="Draft order" submitLabel="Submit" ready={result.ready_to_submit && app !== null} saving={order.saving} saveError={order.saveError} onSubmit={() => order.send({})}>
      <p>
        <span className="w-muted">Customer:</span> {result.customerEmail ?? "not set yet"}
        <br />
        <span className="w-muted">Order date:</span> {result.orderDate ?? "the day you submit it"}
      </p>
      <Table columns={COLUMNS} rows={result.items} rowKey={(i) => i.product} empty={result.items.length ? null : "No products yet."} />
      <p className="w-muted">{missing ? `Still needed: ${missing}. Ask in the chat to add it.` : "Not an order yet. You see the prices, and confirm, before it is saved."}</p>
    </Form>
  );
}
