# Verification: step 17, 28 December 2026, commit `6ea9d7c`

Server: https://learn-mcp-step-17.syedshahmirsultan1.workers.dev/mcp

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`; `bash scripts/check-architecture.sh` | Pass: no type errors, 17 of 17 architecture checks | [ARCHITECTURE.md](ARCHITECTURE.md); [CI run, passed](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52290518433) |
| 2. Automated tests | `npm run test:server` (run in two parts); `npm run test:widgets` | Pass: 767 server tests, with the cross-tenant suites, and 17 widget tests. 3 more tests, for the oracle comparison, were added later and pass on their own | [CI run, passed](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52290518433) |
| 3. Browser | Claude in Chrome on claude.ai, 10 oracle questions as two test users | 10 of 10 show what the oracle says. 2 display problems found, not fixed | [verification/browser/results.md](verification/browser/results.md) and its screenshots |
| 4. Domain | `npm run oracle`: 10 oracle cases over MCP as two test users, money exact to the cent | 10 of 10 match | [verification/oracle.md](verification/oracle.md), [verification/oracle-results.md](verification/oracle-results.md) |

## My two design calls

- **Browser driver: Claude in Chrome.** It tests the real claude.ai with my deployed server, and it has no extra fee.
- **Oracle:** ten cases with a money total, a top 3, two date edges, an empty result, one customer, one product, a company total and two cross-tenant requests. Money must match to the cent, and counts and names must match exactly. I worked out the figures in Google Sheets from the raw seed rows, not from the server.

I signed in to both test accounts myself. Claude never typed a password.

## What failed and what I changed

- **No oracle case failed.**
- **My own spreadsheet was wrong first.** Google Sheets had read two quantities as dates, so February looked bigger than July to September together. I corrected the two cells before any comparison was run.
- **Known issue, not fixed: the Total column is cut off** in the orders table when it has enough rows to scroll. The numbers are right, but the reader must scroll sideways to see all of each total ([case 7](verification/browser/case-07-A.png)).
- **Known issue, not fixed: "1 matching orders"** should say "1 matching order" ([case 5](verification/browser/case-05-A.png)).

I decided to change no server code in this step after seeing these results.

## What this does not prove

- **Tool choice across many prompts.** The automated eval has not been run, because it needs API credits. I ran the 30 prompts once by hand in claude.ai and ChatGPT, and the server's log shows which tools were called (`evals/manual-pass.md`). claude.ai: 22 clean passes, 3 right tools that were refused because a permission was missing, and 5 where the expected call was never made. ChatGPT: 26 passes and 4 where the expected call was never made. The arguments were not checked, and one run per prompt says little about how often a model chooses well.
- **Company B's totals after the manual pass.** The run added orders to Company B after the oracle check, so oracle case 11 no longer matches the live data.
- **ChatGPT at levels 3 and 4.** I used it for a few calls and saw the widgets, but did not check them against the oracle.
- **That the comparison catches a wrong answer from the live server.** Its unit tests catch a one-cent difference, a wrong order and a missing row, but no live case has been made to fail on purpose yet.
- **Errors inside a widget's own frame.** The page's console showed none, but it may not list errors from inside that frame.
- **Other roles and writes.** Both test users are admins, and every oracle case only reads data.
- **Company B's 2025 figures as proof of isolation.** Both companies hold the same demo sales for 2025. The proof comes from order SO-1120, which only Company B has, and from the cross-tenant tests.
- **Real customer data or volumes.** The seed has 119 orders.
- **Speed.** ChatGPT's calls ran far from the database and took seconds, not milliseconds (see [NOTES.md](NOTES.md)).
