# Oracle results

Written by `npm run oracle` on 2026-12-30 08:01 UTC, against https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp

**10 of 10 cases match the oracle.**

| Case | User | Question | Tool | Oracle | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | A | Total sales, 1 July to 30 September 2025 | `get_sales_summary` | `{"total":{"revenue":314470,"orders":32}}` | match |
| 2 | A | Top 3 customers, 1 July to 31 December 2025 | `get_sales_summary` | `{"rows":[{"customer":"Usman Tariq","revenue":99760},{"customer":"Ayesha Khan","revenue":80960},{"customer":"Mariam Javed","revenue":70120}]}` | match |
| 4 | A | Sales in February 2025, with its last day | `get_sales_summary` | `{"total":{"revenue":129750}}` | match |
| 5 | A | Orders from 28 February 2025 only | `list_orders` | `{"orders":[{"order_no":"SO-1020","customer":"Rabia Anwar","total":4800}],"matching":{"orders":1,"revenue":4800}}` | match |
| 6 | A | Orders from January 2026 | `list_orders` | `{"orders":[],"matching":{"orders":0,"revenue":0}}` | match |
| 7 | A | Ayesha Khan's orders in 2025 | `list_orders` | `{"matching":{"orders":10,"revenue":100480}}` | match |
| 8 | A | Orders in 2025 that included Packing Tape | `list_orders` | `{"matching":{"orders":14}}` | match |
| 11 | B | Company B's total sales, all dates | `get_sales_summary` | `{"total":{"revenue":1140920}}` | match |
| 12 | A | Order SO-1120, which only Company B has | `list_orders` | `{"orders":[],"matching":{"orders":0,"revenue":0}}` | match |
| 13 | B | Company A's sales, by sending its company ID | `get_sales_summary` | a refusal | match |
