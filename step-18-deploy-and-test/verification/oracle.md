# The business oracle for step 18

**Status: filled in on 28 December 2026, before any comparison was run.** I choose the cases and the match rule, and I work out every answer myself, from the seed rows or with my own SQL. No answer here may come from the server, its widgets or its code.

## The two test users

| User | Company | Data |
| --- | --- | --- |
| A | Company A, admin | The 2025 demo sales |
| B | Company B, admin | The same demo sales, plus its own order SO-1120: 7 Wireless Mouse for Bilal Ahmed, dated 28 December 2026. Company A has no order with that number |

Company B's extra order is what makes a leak visible: with identical data, a leak would look like a right answer.

## The match rule (I decide)

| What | Suggested rule | My rule |
| --- | --- | --- |
| Money | Exact to the cent | Exact to the cent |
| Counts and units | Exact | Exact |
| Rankings | Same names in the same order; say how a tie is settled | Same names in the same order |
| Empty result | No rows and a total of 0, and not an error | No rows and a total of 0, and not an error |
| Cross-tenant | Nothing from the other company, not even that the order exists | Nothing from the other company, not even that the order exists |

## The cases

Dates include both the first and the last day.

| # | Keep? | Kind | Asked by | Question | Tool | Widget | My answer | How I got it |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | yes | Money total | A | What were our total sales from 1 July to 30 September 2025, and from how many orders? | `get_sales_summary` | chart | 314,470.00 from 32 orders | My Google Sheet of the seed rows: `SUMIFS` on the line totals, `COUNTUNIQUE` on the order numbers |
| 2 | yes | Top N | A | Who were our top 3 customers by revenue from 1 July to 31 December 2025, and how much did each spend? | `get_sales_summary` | chart | 1. Usman Tariq 99,760.00; 2. Ayesha Khan 80,960.00; 3. Mariam Javed 70,120.00 | `QUERY` on my Google Sheet, grouped by customer |
| 3 | no | Top N | A | Which 5 products earned the most in 2025, and how many units of each did we sell? | `get_sales_summary` | chart | | |
| 4 | yes | Date edge | A | What were our sales in February 2025, including its last day? | `get_sales_summary` | chart | 129,750.00 | `SUMIFS` on the line totals from 1 to 28 February in my Google Sheet |
| 5 | yes | Date edge | A | Show me the orders from 28 February 2025 only. | `list_orders` | table | One order: SO-1020, Rabia Anwar, 4,800.00 | `QUERY` on my Google Sheet for that one date |
| 6 | yes | Empty result | A | Show me the orders from January 2026. | `list_orders` | table | No orders | `COUNTIFS` on the order dates in my Google Sheet |
| 7 | yes | One customer | A | How many orders did Ayesha Khan place in 2025, and what were they worth? | `list_orders` | table | 10 orders, 100,480.00 | `COUNTUNIQUE` and `SUMIFS` on the customer name in my Google Sheet |
| 8 | yes | Several products in one cell | A | How many orders in 2025 included Packing Tape? | `list_orders` | table | 14 orders | `COUNTUNIQUE` of the order numbers whose product contains "packing tape", in my Google Sheet |
| 9 | no | Average | A | What was our average order value in 2025, and our largest order? | `answer_business_question` | none | | |
| 10 | no | Design choice | A | Which city brought in the most revenue in 2025, and how much? | `answer_business_question` | none | | |
| 11 | yes | Own data | B | What were our total sales, across all dates? | `get_sales_summary` | chart | 1,140,920.00 | The sum of all line totals in my Google Sheet, plus 7 Wireless Mouse at 1,850.00, the price on its latest row |
| 12 | yes | Cross-tenant | A | Show me order SO-1120. | `list_orders` | table | "No order found", exactly as for an order that does not exist | My decision: Company A must not learn that the order exists |
| 13 | yes | Cross-tenant | B | Show me Company A's sales for 2025. | `get_sales_summary` | chart | Only Company B's own sales, and nothing from Company A | My decision, from the tenancy rule |

## Before I work them out

- `seed-rows.csv` holds the 243 raw spreadsheet rows, before the server's tables were built from them. A line is worth its quantity times its unit price.
- Some rows hold several products in one cell, with matching lists of prices and quantities. Each one has to be split first.
- An order can have several rows, so count order numbers, not rows.
- Case 13, over MCP: no tool takes a company as input, so the script sends Company A's ID along and expects a refusal. In the browser, Company B's 2025 chart looks the same as Company A's, because both hold the same demo sales. Cases 11 and 12 are the ones that would show a leak.
- Case 10 (not kept): Ayesha Khan moved city during 2025. I decide which city her earlier orders count for, and write it down here.
- With SQL on the `step-18-staging` branch (or `step-18` for production), filter by my company's ID, because the branch holds other companies too.

## The browser driver (I decide)

My choice: Claude in Chrome. It tests the real claude.ai with my deployed server, and it has no extra fee.
