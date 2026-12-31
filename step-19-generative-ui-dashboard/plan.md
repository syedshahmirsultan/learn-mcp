# Dashboard plan: ask in plain language, get the right screen (step 19)

**Status: approved by the owner on 30 December 2026, with all four recommendations below.** If the work later has to leave this plan, the plan is changed and approved again first.

## In short

- The user asks a question. The model picks a tool and describes the screen it wants from **approved parts**. The server checks that description, reads Neon and fills in every number.
- **One new tool, `show_dashboard`,** draws several parts on one screen: KPI cards, charts and an orders table.
- **The existing tools stay** for questions that need one part, and for work that saves or follows something: the order form, the draft, imports and reports.
- **No new database tables.** No new skill either: `monthly-sales-review` is updated.

## Decisions (all four approved as recommended)

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | **How do several parts get on the screen?** (A) The model calls one tool per part, and each draws its own box in the chat. (B) The model calls `show_dashboard` once with a list of parts, and gets one screen. | **B.** One call, one database snapshot and one layout, so the figures on the screen agree with each other. The cost: a new tool that overlaps a little with `get_sales_summary`, so the descriptions must say clearly when to use which, and instruction 5 must test it. |
| 2 | **Who turns "last quarter" into dates?** The model, or the server? | **The server.** The model sends `last_quarter`, and the server uses the company's financial year. The model may not know when that year starts. Exact dates still work. |
| 3 | **Should there be a forecast?** The step's introduction mentions "last quarter's sales forecast", but nothing here calculates one. | **No.** Show the past trend and say that it isn't a forecast. A made-up method would look like a fact on a chart. |
| 4 | **Demo data.** The demo sales are all from 2025. Today, "last quarter" means 2026, so it would be empty. | **Add an option to the seed script** that moves the demo dates forward by whole months, for your step 19 company only. Without it, test with dates in 2025. |

## How a question becomes a screen

1. The user asks: "How did we do last quarter?"
2. The model reads the tool descriptions and calls `show_dashboard` with a period and a list of parts.
3. The server checks the call against a strict Zod schema. An unknown part or too many parts gives an error that says what is allowed.
4. The server takes the company from the verified token, and reads all the parts in **one read-only transaction** with row-level security.
5. The result goes back as text for the model, and as structured data for the widget.
6. The widget draws it in a fixed order: cards, then charts, then the table. The model adds one or two sentences of its own.

An app without widgets still gets the full answer as text.

## The new tool: `show_dashboard`

An example call:

```json
{
  "period": "last_quarter",
  "compare": "previous_period",
  "parts": [
    { "kind": "kpi", "metric": "revenue" },
    { "kind": "kpi", "metric": "orders" },
    { "kind": "kpi", "metric": "average_order" },
    { "kind": "chart", "by": "month" },
    { "kind": "chart", "by": "product", "limit": 5 }
  ]
}
```

| Input | Allowed values |
| --- | --- |
| `period` | `this_month`, `last_month`, `this_quarter`, `last_quarter`, `this_year`, `last_year`, or exact `from` and `to` dates |
| `compare` | `previous_period`, `same_period_last_year` or `none` |
| `kpi` part | `revenue`, `orders`, `average_order`, `large_orders` or `target_progress` |
| `chart` part | by `month`, `product` or `customer`. A month chart can show the 12 months up to the end of the period |
| `table` part | `orders` or `large_orders`, 20 rows at most |

**Limits:** 1 to 6 parts, with at most 4 cards, 2 charts and 1 table.

**It also returns** the exact dates used, the currency, and the date of the newest order. So an empty screen can say "No orders from 1 July to 30 September 2026. Your newest order is from 30 December 2025", and not only "No data".

- Quarters and years follow the company's financial year. Without company settings they follow the calendar year, and the screen says so.
- A period that is still running is compared with the same number of days of the earlier one, and is marked "so far".
- `target_progress` works only for whole months, because the target is monthly. A quarter's target is three times the monthly one. Without a target, the card says that none is set.

## The five kinds of widget

| Part | Use it for | Where it appears |
| --- | --- | --- |
| **KPI card** | One figure, and how it changed | `show_dashboard` |
| **Chart** | A trend by month, or a ranking | `show_dashboard`, `get_sales_summary` |
| **Table** | Rows to read or look up | `show_dashboard`, `list_orders`, `answer_business_question` (new) |
| **Form** | Entering an order, or checking a draft | `open_order_form`, `view_draft` (new) |
| **Report** | Work that takes time: its progress, then its result | `start_sales_report`, `generate_sales_report`, `get_report_status`, `get_import_status` (new) |

All five share one set of props (title, period, currency, loading, empty and error states) and the host's colours, light and dark.

**The form and the report are never inside a dashboard.** The form saves data, and the report keeps asking the server for news. Each stays a widget of its own, so a screen that only shows figures can't save anything.

## Ten intents

| # | The user asks | Tool and main inputs | Skill | What the user sees |
| --- | --- | --- | --- | --- |
| 1 | "How did we do last quarter?" | `show_dashboard`: `last_quarter`, against the previous period | none | Cards for revenue, orders and average order; a month chart; the top 5 products |
| 2 | "Give me November's sales review." | `show_dashboard`: November, against October, with a 12-month chart | `monthly-sales-review` | Cards, the 12-month trend and the top products, then a written review with recommendations |
| 3 | "Are we on track for this month's target?" | `show_dashboard`: `this_month`, with `target_progress` | none | A target card and a revenue card, both marked "so far" |
| 4 | "Any big orders this month, and who from?" | `show_dashboard`: `this_month`, with `large_orders` | none | A large-orders card, a customer chart and a table of the large orders |
| 5 | "Which products sell best this year?" | `get_sales_summary`: by product | none | One chart: a ranking |
| 6 | "What did Khan Stationers order since October?" | `list_orders`: customer and date | none | One table, with **Load more** |
| 7 | "Which customers have stopped ordering?" | `answer_business_question`: `inactive_customers` | none | One table (today: text only) |
| 8 | "New order for Ayesha: 5 boxes of green tea." | `open_order_form`, already filled in | none | The form. **Create order** calls `create_order`, which asks for confirmation |
| 9 | "What's in my draft order?" | `view_draft` | none | The form as a summary of the draft (today: text only). **Submit** calls `submit_draft`, not `create_order`, so the order can't be saved twice |
| 10 | "Did my import work?" and "Prepare the full 2025 report." | `get_import_status`, or the report tool the app is shown | none | The report widget: rows saved and failed with the reasons, or the report's progress and result |

**Where the data comes from:** 1 to 7 from Neon; 8 from Neon, for the lists of customers and products; 9 from the user's Durable Object; 10 from Neon, where the queue's consumer and the Workflow save their progress.

### When no widget fits

| The user asks | What should happen |
| --- | --- |
| "What will we sell next month?" | The past trend, and a plain sentence that this server doesn't forecast |
| "Can I give 15% off?" | `search_sales_policy`, answered in words with its source |
| "Compare us with our competitors." | No tool. The model says that it only has this company's own sales |

## Rules that keep it safe

- **The model chooses, and the server fills in.** The call has no field for a figure, SQL, HTML, a colour or a company. Every number comes from Neon.
- **One company per screen.** Every query names the company and runs under row-level security. All members see the whole company's sales, as they do today.
- **Names are shown as plain text** through React, never as HTML, and are marked as untrusted for the model.
- **Buttons act as the signed-in user.** The server checks the role, scope and input again on every click, and the existing confirmations stay.
- **Read-only.** `show_dashboard` needs only `sales:read`, and has the read-only annotation.
- **Standard MCP Apps only,** so the same widgets work in Claude and ChatGPT.

## Order of work

| Step instruction | What gets built | How we check it |
| --- | --- | --- |
| 3. Widget library | The five parts, and the current widgets rebuilt on them, with no change in what they do | Widget tests in light and dark, with empty, error and long-name cases |
| 4. Intents to screens | Periods, `show_dashboard`, the dashboard widget, widgets for three existing tools, the updated skill and descriptions, and the seed option | Tests for period dates, the limits, matching totals between parts, and two companies that never see each other's data |
| 5. Evaluation | 20 prompts with the expected tool and widget, including the three where no widget fits | You run them in Claude and ChatGPT |

## Risks

| Risk | What we do |
| --- | --- |
| The model picks `show_dashboard` for everything, or never | Each description says when to use the other tool. Instruction 5 measures it in both apps |
| ChatGPT composes the screen differently from Claude | Any allowed combination must look right. The evaluation checks the key parts, not one exact list |
| ChatGPT sometimes writes its own sales report instead of calling the report tool (known from step 18, due 15 January 2027) | Prompt 10 tests it again. Clearer descriptions may help, but that isn't proven |
| The dashboard repeats `get_sales_summary`'s SQL and the two drift apart | Both use the same query code in `src/sales`, and a test compares their totals |
