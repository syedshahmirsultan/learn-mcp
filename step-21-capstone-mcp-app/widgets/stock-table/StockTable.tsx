import { useEffect, useState } from "react";
import { Part, Table } from "../parts";
import { Ask } from "../shared/Ask";
import { count } from "../shared/format";
import { STOCK_COLUMNS, type StockRow } from "../shared/inventory";
import { useToolCall } from "../shared/use-tool-call";
import { useWidget } from "../shared/use-widget";

// What show_stock takes and returns (src/tools/show-stock.ts).
interface Filter {
  search?: string;
  category?: string;
  low_only?: boolean;
  limit?: number;
}
interface Page {
  products: StockRow[];
  matching: number;
  low: number;
  nextCursor: string | null;
}

/** The products and their stock. Searching and "Load more" call show_stock again, as the signed-in user. */
export function StockTable() {
  const { app, input, result, toolError, error } = useWidget<Filter & { cursor?: string }, Page>("StockTable");
  const [page, setPage] = useState<Page | null>(null);
  const [filter, setFilter] = useState<Filter>({});
  const [search, setSearch] = useState("");
  const calls = useToolCall<Page>(app);

  // A result from the host starts the table again: the model may have asked for something else.
  useEffect(() => {
    if (!result) return;
    const { cursor: _cursor, ...asked } = input ?? {};
    setPage(result);
    setFilter(asked);
    setSearch(asked.search ?? "");
    // Only a new result may do that, not the input that arrives before it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  if (error || toolError || !page) {
    return <Part kind="table" title="Stock" error={error ? `Couldn't connect to the chat: ${error.message}` : toolError} loading="Loading the stock…" />;
  }

  const find = (next: Filter) => {
    const { search: words, ...rest } = next;
    const clean = { ...rest, ...(words?.trim() && { search: words.trim() }) };
    calls.call("show_stock", clean, (first) => {
      setFilter(clean);
      setPage(first);
    });
  };
  const more = () =>
    calls.call("show_stock", { ...filter, cursor: page.nextCursor }, (next) => setPage({ ...next, products: [...page.products, ...next.products] }));

  return (
    <Part kind="stock" title="Stock" period={filter.category}>
      <form
        className="filters"
        onSubmit={(e) => {
          e.preventDefault();
          find({ ...filter, search });
        }}
      >
        <input type="search" value={search} maxLength={80} placeholder="Find a product" aria-label="Find a product" onChange={(e) => setSearch(e.target.value)} />
        <button type="submit" disabled={calls.busy}>
          Search
        </button>
        <label>
          <input type="checkbox" checked={filter.low_only ?? false} disabled={calls.busy} onChange={(e) => find({ ...filter, search, low_only: e.target.checked })} /> Only low
        </label>
      </form>
      <Table
        note={`${count.format(page.matching)} ${page.matching === 1 ? "product" : "products"}, ${count.format(page.low)} low. Sales that nobody recorded aren't in these figures, so look at when each was counted.`}
        columns={STOCK_COLUMNS}
        rows={page.products}
        rowKey={(p) => String(p.product_id)}
        empty={page.products.length === 0 ? (filter.search || filter.category || filter.low_only ? "No product matches this." : "Your company has no products yet.") : null}
        onMore={page.nextCursor ? more : undefined}
        loadingMore={calls.busy}
        moreError={calls.failed}
      />
      {/* With rows, the table itself shows why a call failed. */}
      {page.products.length === 0 && calls.failed && <p className="w-error" role="alert">{calls.failed}</p>}
      {page.low > 0 && <Ask app={app} text="Open the reorder form for what is low.">Reorder what is low</Ask>}
    </Part>
  );
}
