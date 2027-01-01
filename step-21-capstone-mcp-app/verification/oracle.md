# The business oracle for Stockroom Inventory

**Status: empty. The owner fills it in before any comparison is run.** I choose the cases from the client's acceptance tests, and I work out every answer myself, from the raw rows or with my own SQL. No answer here may come from the server, its screens or its code, or from Claude.

## The client's acceptance tests

In the client's own words, copied from [CLIENT.md](../CLIENT.md), section 5.

| # | The client's words | Cases below |
| --- | --- | --- |
| 1 | "Make sure stock value at cost" | |
| 2 | "Stock value at cost, open orders, late orders, and low items" | |
| 3 | "Both" (asked: a late order, or something not counted lately?) | |
| 4 | "Clearly tells that it found nothing, with a clear thing that it's not there or something like that. That clearly communicates the message, so I can save my time." | |
| 5 | "My data must never be shared with someone else, and someone else's data should never be merged into my data, so it creates confusion in my system and wastes my time." | |

## The two test users

| User | Company on staging | Data |
| --- | --- | --- |
| A | `Oracle A's company` (sign up with the name `Oracle A`) | The sample `grocery` |
| B | `Oracle B's company` (sign up with the name `Oracle B`) | The sample `stationery` |

Both samples sell "Hand soap, 100 g" and "Ball pens", and both have an order PO-1001, with other figures. So a leak shows as a wrong number.

## The match rule (I decide)

| What | My rule |
| --- | --- |
| Money | |
| Quantities, also parts such as 0.5 kg | |
| Rankings, and ties | |
| Dates, and which time zone "today" and "late" use | |
| Empty result | |
| Another company's data | |

## The cases

At least one of each kind: a money total, a ranking, a date edge, an empty result and a request for another company's data.

| # | Kind | Asked by | Question, as the client would ask it | My answer | How I got it | From acceptance test |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | | | | | | |
| 2 | | | | | | |
| 3 | | | | | | |
| 4 | | | | | | |
| 5 | | | | | | |
| 6 | | | | | | |
| 7 | | | | | | |
| 8 | | | | | | |

## Before I work them out

- `rows/` holds the raw rows of both companies, copied from staging without adding anything up (`npm run oracle:rows -- <A's company id> <B's company id>`). Open them in a spreadsheet.
- **Stock is not a column.** It is the sum of all `quantity` values of a product in `stock_movements.csv`. Taken and damaged goods are negative there.
- **What came for an order** is the sum of the movements that carry its `po_number`.
- Times in the rows are in UTC. The company's own time zone is in `settings.csv`.
- "Late", "not counted for a week" and "used in the last 30 days" depend on the day. Write down the day for which an answer is right, and run the comparison on that day.
