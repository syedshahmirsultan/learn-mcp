import { useEffect, useState } from "react";
import { Part, Table } from "../parts";
import { ORDER_COLUMNS, type Order } from "../shared/sales";
import { useWidget } from "../shared/use-widget";
import { count, money, resultText } from "../shared/format";

// The shape list_orders returns as structuredContent (its Zod output schema,
// src/tools/list-orders.ts). Kept by hand: widgets never import server code.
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

  if (error || toolError || !result) {
    return <Part kind="table" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading orders…" />;
  }
  if (result.matching.orders === 0) return <Part kind="table" empty="No orders match these filters." />;

  return (
    <Table
      columns={ORDER_COLUMNS}
      rows={orders}
      rowKey={(o) => o.order_no}
      note={
        <span className="orders-summary">
          <strong>{count.format(result.matching.orders)}</strong> matching {result.matching.orders === 1 ? "order" : "orders"}, revenue{" "}
          <strong>{money.format(result.matching.revenue)}</strong> · showing {count.format(orders.length)}, newest first
        </span>
      }
      // The table fills one render after the result arrives.
      empty={orders.length === 0 ? "Loading orders…" : null}
      onMore={nextCursor && app ? () => void loadMore() : undefined}
      loadingMore={loading}
      moreError={loadError}
    />
  );
}
