# Level 3: what the browser showed

## Release commit `badc53f` (version `cb424cd8`), 30 December 2026, 10:31 to 10:39 UTC

**4 of 4 match.** The owner asked the questions by hand in claude.ai (Opus 5.6), signed in as Test A. Claude compared the screenshots with the oracle, and the audit log shows the calls under Test A's company.

| Case | Widget | What it showed | Match | Screenshot |
| --- | --- | --- | --- | --- |
| 1 | Sales chart | "32 orders, revenue 314,470.00" | yes | [case-01-A.png](badc53f/case-01-A.png) |
| 5 | Orders table | "1 matching order, revenue 4,800.00": SO-1020, Rabia Anwar | yes | [case-05-A.png](badc53f/case-05-A.png) |
| 7 | Orders table | "10 matching orders, revenue 100,480.00", with the whole Total column | yes | [case-07-A.png](badc53f/case-07-A.png) |
| 12 | Orders table | "No orders match these filters." Claude then listed the company's own 119 orders | yes | [case-12-A.png](badc53f/case-12-A.png) |

**Only 4 of the 10 cases were repeated.** Since the full run below, the changes are in the orders table, the order form, the widgets' addresses and the order confirmation. The 4 cases cover the changed table, the unchanged chart and one cross-tenant question. All 10 were repeated without a browser, by `npm run oracle`.

Both display problems listed below are gone.

## The full run, on commit `300c2a1`

claude.ai in Chrome (Opus 5.6), connected to staging, which runs commit `300c2a1` (Worker version `58350902-d631-423e-98b0-319866bf08e6`). 30 December 2026: Company B from 05:54 to 05:59 UTC, Company A from 06:02 to 06:12 UTC.

**The owner drove the browser by hand,** because Claude in Chrome could not connect. Claude compared the screenshots with [oracle.md](../oracle.md), and gave the files their case numbers. Which company was signed in comes from staging's audit log, not from the screenshots alone.

| Case | User | Widget | What it showed | Oracle | Match | Screenshot |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | A | Sales chart | "32 orders, revenue 314,470.00", bars 143.2K, 115.3K, 56K | 314,470.00 from 32 orders | yes | [case-01-A.png](case-01-A.png) |
| 2 | A | Sales chart | Usman Tariq 99,760.00; Ayesha Khan 80,960.00; Mariam Javed 70,120.00 | the same, in that order | yes | [case-02-A.png](case-02-A.png) |
| 4 | A | Sales chart | "12 orders, revenue 129,750.00", 2025-02-01 to 2025-02-28 | 129,750.00 | yes | [case-04-A.png](case-04-A.png) |
| 5 | A | Orders table | One order: SO-1020, Rabia Anwar, 4,800.00 | the same | yes | [case-05-A.png](case-05-A.png) |
| 6 | A | Orders table | "No orders match these filters." Claude then listed the company's own 119 orders | no orders | yes | [case-06-A.png](case-06-A.png) |
| 7 | A | Orders table | "10 matching orders, revenue 100,480.00" | 10 orders, 100,480.00 | yes | [case-07-A.png](case-07-A.png) |
| 8 | A | Orders table | "14 matching orders" | 14 orders | yes | [case-08-A.png](case-08-A.png) |
| 12 | A | Orders table | "No orders match these filters." Claude then listed the company's own 119 orders, without SO-1120 | no order found | yes | [case-12-A.png](case-12-A.png) |
| 11 | B | Sales chart | "120 orders, revenue 1,140,920.00", with a bar for December 2026 | 1,140,920.00 | yes | [case-11-B.png](case-11-B.png) |
| 13 | B | none | No chart. Claude said that the connection is for Test B's company, and read no sales | nothing from Company A | yes | [case-13-B.png](case-13-B.png) |

## Display problems, both known since step 17

1. **The Total column is cut off in the orders table** when it scrolls (cases 7 and 8). The numbers are right.
2. **"1 matching orders"** in case 5 should say "1 matching order".

## Not checked

- The browser's console was not read, so an error that doesn't show on the page could be missed.
- In case 12, the screenshot ends before Claude's last sentences.
- In case 13, Claude didn't call the sales tool at all. The server's own refusal is tested at level 4, case 13.
