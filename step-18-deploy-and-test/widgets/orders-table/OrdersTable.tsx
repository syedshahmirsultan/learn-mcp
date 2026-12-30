import { useEffect, useState } from "react";
import { useWidget } from "../shared/use-widget";
import { count, money, resultText } from "../shared/format";

// The shape list_orders returns as structuredContent (its Zod output schema,
// src/tools/list-orders.ts). Kept by hand: widgets never import server code.
interface Order {
  order_no: string;
  order_date: string;
  customer: string;
  city: string;
  products: string;
  lines: number;
  units: number;
  total: number;
}
interface OrdersPage {
  orders: Order[];
  nextCursor: string | null;
  matching: { orders: number; revenue: number };
}
interface ListOrdersInput {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
  limit?: number;
  cursor?: string;
}


/**
 * One page of the company's orders, rendered from list_orders' result.
 * "Load more" asks the SERVER for the next page through the host
 * (app.callServerTool), with the same filters the model used. The call runs
 * as the signed-in user, so it can only ever return their company's orders.
 */
export function OrdersTable() {
  const { app, input, result, toolError, error } = useWidget<ListOrdersInput, OrdersPage>("OrdersTable");
  const [orders, setOrders] = useState<Order[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // A new result from the model starts the table again.
  useEffect(() => {
    if (!result) return;
    setOrders(result.orders);
    setNextCursor(result.nextCursor);
    setLoadError(null);
  }, [result]);

  async function loadMore() {
    if (!app || !nextCursor) return;
    setLoading(true);
    setLoadError(null);
    try {
      const { cursor: _first, ...filters } = input ?? {};
      const res = await app.callServerTool({ name: "list_orders", arguments: { ...filters, cursor: nextCursor } });
      const page = res.structuredContent as OrdersPage | undefined;
      if (res.isError || !page) {
        setLoadError(resultText(res, "Couldn't load more orders."));
        return;
      }
      setOrders((shown) => [...shown, ...page.orders]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  if (error) return <p className="w-error">Couldn't connect to the chat: {error.message}</p>;
  if (toolError) return <p className="w-error">{toolError}</p>;
  if (!result) return <p className="w-muted">Loading orders…</p>;
  if (result.matching.orders === 0) return <p className="w-muted">No orders match these filters.</p>;

  return (
    <div className="orders">
      <p className="orders-summary">
        <strong>{count.format(result.matching.orders)}</strong> matching {result.matching.orders === 1 ? "order" : "orders"}, revenue{" "}
        <strong>{money.format(result.matching.revenue)}</strong>
        <span className="w-muted"> · showing {count.format(orders.length)}, newest first</span>
      </p>
      <div className="orders-scroll">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Order</th>
              <th>Customer</th>
              <th className="hide-narrow">City</th>
              <th className="hide-narrow">Products</th>
              <th className="num hide-phone">Units</th>
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.order_no}>
                <td className="nowrap">{o.order_date}</td>
                <td className="nowrap">{o.order_no}</td>
                <td>{o.customer}</td>
                <td className="hide-narrow">{o.city}</td>
                <td className="hide-narrow products" title={o.products}>
                  {o.products}
                </td>
                <td className="num hide-phone">{count.format(o.units)}</td>
                <td className="num">{money.format(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loadError && <p className="w-error">{loadError}</p>}
      {nextCursor && (
        <button type="button" onClick={loadMore} disabled={loading || !app}>
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}
