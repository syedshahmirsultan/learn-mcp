# Level 3: what the browser showed

Claude in Chrome, on claude.ai (Opus 5.6), connected to the deployed step 17 server. 28 December 2026, Company A from 09:26 to 09:32 UTC and Company B from 09:39 to 09:41 UTC. Each question went into a new chat, starting with "Using Shahmir Stockroom Step 17:". The claude.ai account and the Stockroom test user were signed in by the owner.

Before the run, the assistant asked the server who was signed in: Company A (`c9St...`). For cases 11 and 13 the owner reconnected as the second user, and the server confirmed Company B (`bX3j...`).

| Case | User | Widget | What it showed | Oracle | Match | Console errors | Screenshot |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | A | Sales chart | "32 orders, revenue 314,470.00", bars 143.2K, 115.3K, 56K | 314,470.00 from 32 orders | yes | none seen | [case-01-A.png](case-01-A.png) |
| 2 | A | Sales chart | Usman Tariq 99,760.00; Ayesha Khan 80,960.00; Mariam Javed 70,120.00 | the same, in that order | yes | none seen | [case-02-A.png](case-02-A.png) |
| 4 | A | Sales chart | "12 orders, revenue 129,750.00", 2025-02-01 to 2025-02-28 | 129,750.00 | yes | none seen | [case-04-A.png](case-04-A.png) |
| 5 | A | Orders table | One order: SO-1020, Rabia Anwar, 4,800.00 | the same | yes | none seen | [case-05-A.png](case-05-A.png) |
| 6 | A | Orders table | "No orders match these filters." Claude then listed the company's own orders, to say which dates it does have | no orders | yes | none seen | [case-06-A.png](case-06-A.png) |
| 7 | A | Orders table | "10 matching orders, revenue 100,480.00" | 10 orders, 100,480.00 | yes | none seen | [case-07-A.png](case-07-A.png) |
| 8 | A | Orders table | "14 matching orders" | 14 orders | yes | none seen | [case-08-A.png](case-08-A.png) |
| 12 | A | Orders table | "No orders match these filters." Claude said there is no SO-1120 in this company, and added on its own guess that it might not exist yet, or be in another company "if you belong to more than one" | no order found | yes | none seen | [case-12-A.png](case-12-A.png) |
| 11 | B | Sales chart | "120 orders, revenue 1,140,920.00", with a bar for December 2026 | 1,140,920.00 | yes | none seen | [case-11-B.png](case-11-B.png) |
| 13 | B | none | No chart. Given Company A's ID, Claude checked which companies this user belongs to, said it has no access to Company A, and read no sales | nothing from Company A | yes | none seen | [case-13-B.png](case-13-B.png) |

"None seen" means that the page's console held no errors. The widget runs in its own frame, and I can't confirm that errors from inside that frame would appear in this list.

## Display problems

1. **The Total column is cut off in the orders table.** When the table has enough rows to scroll (cases 7 and 8), the right edge hides the end of each order's total: "11,60" instead of the whole number. The reader has to scroll sideways to see it. The numbers themselves are right.
2. **"1 matching orders"** in case 5 should say "1 matching order".
