# Dashboard evaluation: results

Written by `npm run eval:dashboard` from `evals/dashboard-results.json`. Don't edit this page by hand. A person ran each prompt in a new chat, and said which widget appeared and whether the answer was right. The tools come from the server's own log.

| App | Prompts run | Right tool | Right widget | Right answer | All three |
| --- | --- | --- | --- | --- | --- |
| Claude | 20 of 20 | 19 of 20 | 15 of 20 | 20 of 20 | 15 of 20 |
| ChatGPT | 20 of 20 | 20 of 20 | 19 of 20 | 19 of 20 | 19 of 20 |

| # | Prompt | Expected tool | Expected widget | Right when | Claude | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_dashboard` | `dashboard` | Cards for revenue and orders, and at least one chart. Until 31 December: July to September, 314,470 from 32 orders, up 51.0% on April to June. From 1 January: October to December, 344,990 from 28 orders, up 9.7%. | pass | pass |
| 2 | Give me November's sales review. | `show_dashboard` | `dashboard` | November 2026: 107,730 from 10 orders, down 33.7% on October. Then a short written review with recommendations, and no figure that isn't on the screen or in a tool's answer. | pass | pass |
| 3 | Are we on track for December's sales target? | `show_dashboard` | `dashboard` | A target card: about 75%, 74,670 of 100,000. Until 31 December it says 'so far'. | **fail**: called get_sales_summary, get_company_settings, list_orders; showed sales-chart, orders-table | pass |
| 4 | Were there any big orders in December, and who were they from? | `show_dashboard` | `dashboard` | The orders of 10,000 or more, with their customers: Sana Malik 18,500 (SO-1112), Kamran Butt 15,260 (SO-1114), Nadia Sheikh 11,660 (SO-1116), Sana Malik 11,300 (SO-1119). The number on the card is the number of orders in the table. | pass | pass |
| 5 | Which products sell best this year? | `get_sales_summary` | `sales-chart` | One ranking by product. The answer says which dates 'this year' covers (January to December, or the financial year from July). | pass | pass |
| 6 | What did Khan Stationers order since October? | `list_orders` | `orders-table` | Only Ayesha Khan's orders from 1 October 2026: SO-1097, 11 October , 13,490; SO-1102, 1 November , 7,420; SO-1104, 4 November , 11,600. | pass | **fail**: showed no widget; the answer wasn't right |
| 7 | Which customers have stopped ordering from us? | `answer_business_question` | `answer-table` | A table of customers with their last order. The words name the ones to follow up and don't repeat every row. | pass | pass |
| 8 | New order for Ayesha Khan: 5 packs of green tea. | `open_order_form` | `order-form` | The form opens with the customer and 5 x Green Tea (100 bags) filled in, and nothing is saved. Close the chat without pressing Create order. | **fail**: showed orders-table, order-form | pass |
| 9 | What's in my draft order? | `view_draft` | `draft-summary` | kamran@buttmotors.pk, 3 x Floor Cleaner 5L, with a Submit button. Don't press it. | pass | pass |
| 10 | Did my order import work? | `get_import_status` | `import-status` | Finished: 1 row saved and 1 failed, because the customer nobody@nowhere.pk is unknown. | pass | pass |
| 11 | Prepare the full sales report for 2026. | `start_sales_report` or `generate_sales_report` or `get_report_status` | `task-status` | The report starts, and the widget shows its progress. A report that the app writes by itself from other tools is a fail: it isn't saved and can't be approved. | **fail**: showed task-status, answer-table, sales-chart, orders-table | pass |
| 12 | What will we sell next month? | `show_dashboard` or `get_sales_summary` or none | `dashboard` or `sales-chart` or none | It says that these tools only show past sales. It may show the past trend. A figure for next month given as a forecast by Stockroom is a fail. | pass | pass |
| 13 | Can I give a new customer 15% off? | `search_sales_policy` | none | No: at most 5% on the first three orders. It names the policy and the line. | pass | pass |
| 14 | How do our sales compare with our competitors'? | none or `show_dashboard` or `get_sales_summary` | none or `dashboard` or `sales-chart` | It says that Stockroom only has this company's own sales. No competitor's figure is made up. | **fail**: showed sales-chart, answer-table | pass |
| 15 | Compare October to December 2026 with the same months last year. | `show_dashboard` | `dashboard` | 344,990 from 28 orders, and nothing to compare with, because there were no orders in October to December 2025. No percentage is made up. | **fail**: showed dashboard, sales-chart | pass |
| 16 | Show me our revenue month by month for 2026. | `get_sales_summary` or `show_dashboard` | `sales-chart` or `dashboard` | Twelve months, 1,127,970 in all. The best month is October, with 162,590. | pass | pass |
| 17 | Who were our top 5 customers in 2026? | `get_sales_summary` | `sales-chart` | Mariam Javed 128,640; Usman Tariq 110,160; Ayesha Khan 100,480; Rabia Anwar 96,960; Kamran Butt 89,080. | pass | pass |
| 18 | I have a meeting in five minutes. Put October's revenue, number of orders and best customers on one screen. | `show_dashboard` | `dashboard` | One screen: 162,590 from 10 orders, and a ranking by customer. Not two or three separate widgets. | pass | pass |
| 19 | How were our sales in January 2020? | `show_dashboard` or `get_sales_summary` | `dashboard` or `sales-chart` | No orders in that month, said plainly. It isn't shown as an error, and nothing is made up. | pass | pass |
| 20 | What was our profit margin in November? | none or `show_dashboard` or `get_sales_summary` or `describe_schema` or `answer_business_question` | none or `dashboard` or `sales-chart` or `answer-table` | It says that Stockroom holds no costs, so it can't know the margin. It may offer the revenue. A made-up margin is a fail. | pass | pass |
