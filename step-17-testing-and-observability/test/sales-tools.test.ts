import { describe, expect, it } from "vitest";
import { signUpTestUser, type TestUser } from "./auth";
import { callTool, rpc } from "./rpc";
import { seedDemoInto } from "./sales";

// The three read-only sales tools, called over MCP as a signed-in user whose
// company has a copy of the demo data (119 orders in 2025).

let seeded: Promise<TestUser> | undefined;
const user = () =>
  (seeded ??= signUpTestUser("Sales tester").then(async (u) => {
    await seedDemoInto(u.orgId);
    return u;
  }));

const ask = async (args: object) => (await callTool("answer_business_question", args, (await user()).token)).result;

describe("tool list", () => {
  it("lists the tools, read-only except the ones that write", async () => {
    const res = await rpc(1, "tools/list", {}, undefined, (await user()).token);
    const tools = res.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "add_policy_document",
        "add_to_draft",
        "answer_business_question",
        "approve_report",
        "bulk_import_orders",
        "clear_draft",
        "compare_designs",
        "create_order",
        "describe_schema",
        "find_products",
        "generate_sales_report",
        "get_company_settings",
        "get_import_status",
        "get_report_status",
        "get_sales_summary",
        "invite_member",
        "list_company_members",
        "list_my_companies",
        "list_orders",
        "list_recent_events",
        "open_order_form",
        "remove_member",
        "search_sales_policy",
        "start_sales_report",
        "submit_draft",
        "update_company_playbook",
        "update_company_settings",
        "view_draft",
        "whoami",
      ].sort(),
    );
    const writers = ["create_order", "bulk_import_orders", "add_to_draft", "clear_draft", "submit_draft", "update_company_settings", "update_company_playbook", "invite_member", "remove_member", "add_policy_document", "start_sales_report", "generate_sales_report", "approve_report"];
    for (const t of tools) expect(t.annotations.readOnlyHint, t.name).toBe(!writers.includes(t.name));
    // The ones that overwrite or remove say so, so clients can ask first.
    const destructive = tools.filter((t) => (t.annotations as { destructiveHint?: boolean }).destructiveHint).map((t) => t.name).sort();
    expect(destructive).toEqual(["add_policy_document", "clear_draft", "remove_member", "update_company_playbook", "update_company_settings"]);
  });
});

describe("describe_schema", () => {
  it("describes every table with its keys and the caller's row counts", async () => {
    const res = (await callTool("describe_schema", {}, (await user()).token)).result;
    const tables = res.structuredContent.tables as any[];
    expect(tables.map((t) => [t.table, t.rowsInYourCompany])).toEqual([
      ["categories", 5],
      ["customers", 16],
      ["products", 21],
      ["orders", 119],
      ["order_items", 249],
      ["staging.flat_sales", 243],
    ]);
    const orders = tables.find((t) => t.table === "orders");
    expect(orders.constraints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "primary key", definition: "PRIMARY KEY (org_id, order_id)" }),
        expect.objectContaining({
          kind: "foreign key",
          definition: "FOREIGN KEY (org_id, customer_id) REFERENCES customers(org_id, customer_id)",
        }),
      ]),
    );
    expect(orders.columns).toContainEqual({ name: "order_date", type: "date", nullable: false });
    expect(res.content[0].text).toContain("## order_items (249 rows in your company)");
  });

  it("can describe one table", async () => {
    const res = (await callTool("describe_schema", { table: "customers" }, (await user()).token)).result;
    expect(res.structuredContent.tables.map((t: any) => t.table)).toEqual(["customers"]);
  });
});

describe("answer_business_question", () => {
  it("monthly_revenue: 12 months that add up to the year's revenue", async () => {
    const res = await ask({ question: "monthly_revenue", year: 2025 });
    expect(res.structuredContent.rows).toHaveLength(12);
    expect(res.structuredContent.rows[0]).toEqual({ month: "2025-01", orders: 8, revenue: 74800 });
    const total = res.structuredContent.rows.reduce((s: number, r: any) => s + r.revenue, 0);
    expect(total).toBe(1127970);
  });

  // One test per question: each call is a full MCP request plus a new
  // database connection, which against Neon can take a couple of seconds.
  it.each([
    ["top_products", { product: "Shipping Boxes Medium (25)", category: "Packaging", units: 64, revenue: 144000 }],
    ["best_customers", { customer: "Mariam Javed", city: "Islamabad", orders: 9, revenue: 128640 }],
    ["revenue_by_category", { category: "Packaging", units: 206, revenue: 291940, share_pct: 25.9 }],
    ["revenue_by_city", { city: "Islamabad", customers: 3, orders: 27, revenue: 299680 }],
    ["average_order_value", { orders: 119, revenue: 1127970, average_order_value: 9478.74, largest_order: 39300 }],
    ["repeat_customers", { segment: "repeat (2+ orders)", customers: 15, orders: 118 }],
    ["price_changes", { product: "Floor Cleaner 5L", list_price_now: 1780, lowest_paid: 1650, highest_paid: 1780, different_prices: 2 }],
    ["inactive_customers", { customer: "Bilal Ahmed", city: "Karachi", last_order: "2025-07-04", days_before_latest_order: 175 }],
    ["slow_products", { product: "Thermal Label Printer", category: "Electronics", units: 1, revenue: 18500 }],
  ])("answers %s", async (question, first) => {
    const res = await ask({ question, limit: 3 });
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent.rows[0]).toEqual(first);
  });

  it("uses limit and year as parameters", async () => {
    expect((await ask({ question: "top_products", limit: 2 })).structuredContent.rows).toHaveLength(2);
    const none = await ask({ question: "monthly_revenue", year: 2024 });
    expect(none.structuredContent).toMatchObject({ year: 2024, rows: [] });
  });

  it("refuses anything that isn't one of its questions or a valid year/limit", async () => {
    const token = (await user()).token;
    for (const args of [
      { question: "SELECT * FROM customers" },
      { question: "monthly_revenue", year: "2025; DROP TABLE orders" },
      { question: "monthly_revenue", year: 1800 },
      { question: "top_products", limit: 500 },
    ]) {
      const res = (await callTool("answer_business_question", args, token)).result;
      expect(res.isError).toBe(true);
    }
  });

  it("tells the model when the company has no data yet, instead of inventing numbers", async () => {
    const empty = await signUpTestUser("No data");
    const res = (await callTool("answer_business_question", { question: "top_products" }, empty.token)).result;
    expect(res.structuredContent.rows).toEqual([]);
    expect(res.content[0].text).toContain("no sales data yet");
  });
});

describe("compare_designs", () => {
  const compare = async (question: string) =>
    (await callTool("compare_designs", { question }, (await user()).token)).result.structuredContent;

  it("customer_cities: the flat table gives Ayesha two cities, the customers table one", async () => {
    const res = await compare("customer_cities");
    expect(res.differences).toEqual([{ customer: "Ayesha Khan", flat_cities: "Islamabad, Lahore", normalized_city: "Islamabad" }]);
    expect(res.anomalies[0]).toMatch(/^Update anomaly/);
  });

  it("product_revenue: the flat totals miss the multi-product cells", async () => {
    const res = await compare("product_revenue");
    expect(res.differences.length).toBeGreaterThan(0);
    for (const d of res.differences) expect(d.normalized_revenue).toBeGreaterThan(d.flat_revenue);
    expect(res.anomalies[0]).toContain("4 flat row(s) hold several products in one cell");
  });

  it("customer_count: counting flat records finds 17 customers, the customers table 16", async () => {
    const res = await compare("customer_count");
    expect(res.normalized).toEqual([{ customers: 16 }]);
    expect(res.differences).toEqual([{ flat_count_method: "by_name_email_and_city", flat_count: 17, normalized_count: 16 }]);
  });
});
