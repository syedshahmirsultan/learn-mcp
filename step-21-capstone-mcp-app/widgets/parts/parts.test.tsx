import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { amount, money, percent } from "../shared/format";
import { Chart, Confirm, Form, KpiCard, Part, Report, Table, type Column } from ".";

beforeEach(cleanup);
const text = () => document.body.textContent;
// What a customer or product could be called. It must be shown, never run.
const NASTY = `<img src=x onerror="alert(1)"><script>alert(2)</script>`;
const LONG = "Extra-long-name-without-a-single-space-".repeat(6);

interface Row { name: string; total: number }
const columns: Column<Row>[] = [{ header: "Name", cell: (r) => r.name }, { header: "Total", cell: (r) => money.format(r.total), number: true }];
const table = (rows: Row[], more: object = {}) => <Table columns={columns} rows={rows} rowKey={(_, i) => String(i)} title="Orders" {...more} />;
const chart = (more: object = {}) => <Chart type="ranking" title="Top products" bars={[{ label: "Tea", value: 5, detail: "1 order" }]} {...more} />;
const kpi = (more: object = {}) => <KpiCard title="Revenue" value={1200} format="money" {...more} />;

describe("every part", () => {
  const parts = {
    KpiCard: kpi,
    Chart: chart,
    Table: (more?: object) => table([{ name: "Tea", total: 5 }], more),
    Form: (more: object = {}) => <Form title="New order" submitLabel="Create" ready saving={false} onSubmit={() => {}} {...more}><input /></Form>,
    Report: (more: object = {}) => <Report title="Stock report" {...more}>done</Report>,
  };
  it.each(Object.entries(parts))("%s shows one message instead of its content: an error first, then loading, then empty", (_name, part) => {
    const full = render(part()).container.textContent;
    cleanup();
    const all = { error: "It broke.", loading: "Loading…", empty: "Nothing here." };
    for (const [props, message, others] of [
      [all, "It broke.", ["Loading…", "Nothing here."]],
      [{ ...all, error: null }, "Loading…", ["Nothing here."]],
      [{ empty: all.empty }, "Nothing here.", []],
    ] as const) {
      const shown = render(part(props)).container.textContent!;
      expect(shown).toContain(message);
      for (const other of others) expect(shown).not.toContain(other);
      expect(shown).not.toBe(full);
      cleanup();
    }
  });
});

describe("text from the data", () => {
  it("is shown as text and never becomes part of the page", () => {
    render(
      <Part kind="test" title={NASTY} note={NASTY}>
        {table([{ name: NASTY, total: 1 }])}
        {chart({ bars: [{ label: NASTY, value: 1, detail: NASTY }] })}
        <Chart type="trend" title={NASTY} bars={[{ label: NASTY, value: 1, detail: NASTY }]} />
        <KpiCard title={NASTY} value={1} note={NASTY} />
        <Confirm summary={NASTY} confirmLabel="Yes" onConfirm={() => {}} onBack={() => {}} saving={false} />
      </Part>,
    );
    expect(document.querySelector("img, script")).toBeNull();
    expect(screen.getAllByText(NASTY).length).toBeGreaterThan(5);
  });

  it("a long name stays whole for whoever points at it", () => {
    render(chart({ bars: [{ label: LONG, value: 1, detail: "1 order" }] }));
    expect(screen.getByRole("listitem").title).toContain(LONG);
  });
});

describe("KpiCard", () => {
  it("writes money with its currency, and without one doesn't guess", () => {
    render(kpi({ currency: "PKR" }));
    expect(text()).toContain(`PKR ${money.format(1200)}`);
    cleanup();
    render(kpi());
    expect(document.querySelector(".kpi-value")?.textContent).toBe(amount(1200));
  });

  it("shows zero as a figure, and a missing value as missing", () => {
    render(kpi({ value: 0 }));
    expect(document.querySelector(".kpi-value")?.textContent).toBe(money.format(0));
    cleanup();
    render(kpi({ value: undefined }));
    expect(text()).toContain("No figure for this period.");
  });

  it("says in words how the figure changed", () => {
    for (const [by, words] of [
      [0.125, `▲ up ${percent.format(0.125)} from June`],
      [-0.5, `▼ down ${percent.format(0.5)} from June`],
      [0.0001, "No change from June"],
      [null, "Nothing to compare with in June"],
    ] as const) {
      render(kpi({ change: { percent: by, against: "June" } }));
      expect(text()).toContain(words);
      cleanup();
    }
  });

  it("fills the bar no further than full when the target is passed", () => {
    render(kpi({ value: 1.4, format: "percent", progress: 1.4 }));
    expect(text()).toContain(percent.format(1.4));
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("100");
    expect(document.querySelector<HTMLElement>(".track span")?.style.width).toBe("100%");
  });
});

describe("Chart and Table", () => {
  it("say so when there is nothing, and keep two equal names apart", () => {
    render(chart({ bars: [] }));
    expect(text()).toContain("Nothing to show for these dates.");
    cleanup();
    render(chart({ bars: [{ label: "Ali", value: 2, detail: "" }, { label: "Ali", value: 1, detail: "" }] }));
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    cleanup();
    render(table([]));
    expect(text()).toContain("Nothing to show.");
  });

  it("draws no bar for zero, and a small one for a small value", () => {
    render(chart({ bars: [{ label: "Tea", value: 10_000, detail: "" }, { label: "Pen", value: 1, detail: "" }, { label: "Ink", value: 0, detail: "" }] }));
    expect([...document.querySelectorAll<HTMLElement>(".rank-bar")].map((bar) => bar.style.width)).toEqual(["100%", "1%", "0%"]);
  });

  it("offers more rows only when there are more", () => {
    const onMore = vi.fn();
    render(table([{ name: "Tea", total: 5 }], { onMore }));
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(onMore).toHaveBeenCalledTimes(1);
    cleanup();
    render(table([{ name: "Tea", total: 5 }]));
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Form and Report", () => {
  it("a form keeps what was filled in when saving fails, and can't be sent twice", () => {
    const form = (more: object) => <Form submitLabel="Create" ready saving={false} onSubmit={() => {}} {...more}><input defaultValue="5 boxes" /></Form>;
    render(form({ saveError: "No such product." }));
    expect(text()).toContain("No such product.");
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("5 boxes");
    cleanup();
    render(form({ saving: true }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Saving…" }).disabled).toBe(true);
  });

  it("a report marks the stage it is on, with a bar only where progress is known", () => {
    render(<Report stages={{ current: 1, list: [{ name: "Count" }, { name: "Read", progress: { done: 1, total: 4, label: "Pages" } }, { name: "Save" }] }} />);
    expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Read");
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    expect(document.querySelector<HTMLElement>(".track span")?.style.width).toBe("25%");
  });
});
