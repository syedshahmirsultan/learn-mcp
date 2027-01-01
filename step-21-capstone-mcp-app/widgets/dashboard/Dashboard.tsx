import { Chart, KpiCard, KpiRow, Part, Table, type Column } from "../parts";
import { Ask } from "../shared/Ask";
import { amount, count } from "../shared/format";
import { countedAgo, day, productName, quantity, STOCK_COLUMNS, stateName, type OrderSummary, type StockRow } from "../shared/inventory";
import { useWidget } from "../shared/use-widget";

// What show_dashboard returns (src/inventory/dashboard.ts).
interface DashboardResult {
  currency: string | null;
  days: number;
  cards: { name: string; title: string; format: "money" | "count"; value: number; note: string | null }[];
  most_used: { product_id: number; name: string; size: string; unit: string; quantity: number }[] | null;
  low_list: { products: StockRow[]; total: number } | null;
  count_list?: { products: StockRow[]; total: number } | null;
  open_order_list: { orders: OrderSummary[]; total: number } | null;
}

const COUNT_COLUMNS: Column<StockRow>[] = [
  { header: "Product", cell: productName },
  { header: "By the records", cell: (p) => quantity(p.on_hand, p.unit), number: true },
  { header: "Counted", cell: (p) => countedAgo(p.last_counted), nowrap: true },
];

const orderColumns = (currency: string | null): Column<OrderSummary>[] => [
  { header: "Order", cell: (o) => o.order_number, nowrap: true },
  { header: "Supplier", cell: (o) => o.supplier },
  { header: "Expected", cell: (o) => (o.expected_on ? day(o.expected_on) : "No day"), nowrap: true },
  { header: "State", cell: stateName },
  { header: "Total", cell: (o) => amount(o.total, currency), number: true, hide: "phone" },
];

/**
 * The state of the stockroom on one screen. The model chose the parts and the
 * server filled them in; this only decides where they go: cards, then the
 * chart, then the tables, so that a screen always looks the same.
 */
export function Dashboard() {
  const { app, result, toolError, error } = useWidget<unknown, DashboardResult>("Dashboard");
  if (error || toolError || !result) {
    return <Part kind="dashboard" title="Stockroom" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the dashboard…" />;
  }
  const { cards, currency, days, most_used, low_list, count_list, open_order_list } = result;
  const value = (name: string) => cards.find((c) => c.name === name)?.value ?? 0;
  const low = low_list?.total ?? value("low_items");

  return (
    <Part kind="dashboard" title="Stockroom now">
      {cards.length > 0 && (
        <KpiRow>
          {cards.map((c) => (
            <KpiCard key={c.name} title={c.title} value={c.value} format={c.format} currency={currency} note={c.note} />
          ))}
        </KpiRow>
      )}
      {most_used && (
        <Chart
          type="ranking"
          title="Used most"
          period={`last ${days} days`}
          note="Issued, damaged, or found missing at a count. Each in its own unit."
          // Plain numbers with the unit beside them: pieces and kilos aren't money.
          bars={most_used.map((p) => ({ label: productName(p), value: p.quantity, text: quantity(p.quantity, p.unit), detail: quantity(p.quantity, p.unit) }))}
          empty={most_used.length === 0 ? `Nothing left the stock in the last ${days} days.` : null}
        />
      )}
      {low_list && (
        <Table
          title="Low items"
          note={low_list.total > low_list.products.length ? `Showing ${low_list.products.length} of ${count.format(low_list.total)}` : undefined}
          columns={STOCK_COLUMNS}
          rows={low_list.products}
          rowKey={(p) => String(p.product_id)}
          empty={low_list.total === 0 ? "Nothing is low." : null}
        />
      )}
      {count_list && (
        <Table
          title="To count"
          note={count_list.total > 0 ? `${count.format(count_list.total)} not counted in 7 days${count_list.total > count_list.products.length ? `, showing ${count_list.products.length}` : ""}. Count them and tell me the figures in the chat.` : undefined}
          columns={COUNT_COLUMNS}
          rows={count_list.products}
          rowKey={(p) => String(p.product_id)}
          empty={count_list.total === 0 ? "Everything was counted in the last 7 days." : null}
        />
      )}
      {open_order_list && (
        <Table
          title="Open orders"
          note={open_order_list.total > open_order_list.orders.length ? `Showing ${open_order_list.orders.length} of ${count.format(open_order_list.total)}, newest first` : undefined}
          columns={orderColumns(currency)}
          rows={open_order_list.orders}
          rowKey={(o) => o.order_number}
          empty={open_order_list.total === 0 ? "No order is open." : null}
        />
      )}
      <div className="actions">
        {low > 0 && !low_list && <Ask app={app} text="Show me the products that are low.">Show what is low</Ask>}
        {low > 0 && <Ask app={app} text="Open the reorder form for what is low.">Reorder what is low</Ask>}
        {value("late_orders") > 0 && <Ask app={app} text="Which purchase orders are late?">Show late orders</Ask>}
      </div>
    </Part>
  );
}
