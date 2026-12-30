# Verification: step 18, release 1.0.0, commit `badc53f`

**Status: the results are in, 30 December 2026. The owner accepted the open findings in [REVIEW.md](REVIEW.md).** The release commit is `badc53f`, on staging as version `cb424cd8`. It changed four times (`300c2a1`, `b6b6437`, `6d93b0d`, `13d3d6a`), because the test plan found faults. Every result in the table is for `badc53f`.

Server: staging, https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp

| Level | What must run on the release commit | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`; `bash scripts/check-architecture.sh`; `bash scripts/check-secrets.sh` | Pass: no type errors, 17 of 17 architecture checks, no secret found | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52723924416) |
| 2. Automated tests | `npm run test:server`, with the cross-tenant suites; `npm run test:widgets`; the evals | Tests pass. **The evals have not run**: they need API credits. The prompts of [TEST-PLAN.md](TEST-PLAN.md), by hand, were used instead, on this commit and the ones before it. The owner accepted that (REVIEW.md, F1) | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52723924416) |
| 3. Browser | The oracle's questions in claude.ai on staging, as two test users | **4 of 4 matched, all as Test A:** cases 1, 5, 7 and 12. The other 6 cases, with both of Test B's, matched on `300c2a1` and were not repeated. The owner drove the browser by hand | [results.md](verification/browser/results.md) and its screenshots |
| 4. Domain | `npm run oracle` on staging: 10 cases, money exact to the cent | Pass: 10 of 10 match, with both cross-tenant cases, on 30 December at 10:24 UTC | [oracle.md](verification/oracle.md), [oracle-results.md](verification/oracle-results.md) |

Step 17's results don't count here. They are about another commit and another server.

## Production, after the deploy

Deployed by the owner on 30 December 2026 at 10:50 UTC: https://learn-mcp-step-18.syedshahmirsultan1.workers.dev/mcp, version `0290e1ec`, from commit `55af037` (the same code as `badc53f`). Without a token it answers 401 and names its own sign-in address. The short check of [TEST-PLAN.md](TEST-PLAN.md) passed in claude.ai and in ChatGPT with a test company: 314,470.00 from 32 orders and 10 orders for 100,480.00, as in the oracle. Screenshots: [claude.png](claude.png), [chatgpt.png](chatgpt.png).

## What failed and what I changed

- **Three server tests failed in a full run on my computer,** before the commit: the connection to the test database dropped, and one test took longer than its limit. All of them passed when run again without a change to the code, and in CI for this commit.

- **The order form couldn't save on a new connection** (test plan, prompt 11). The connection could only read, and a form can't ask for more. Opening the form now needs `sales:write`, so the app asks first. Tested again on staging: it asked for the permission, and then the form opened.
- **The orders table cut off its Total column,** and said "1 matching orders". Both are fixed in `b6b6437`, with a new widget test for the second.
- **The product list in the order form didn't open in Claude Desktop.** It was a text box with suggestions, which that app doesn't show. It is now a normal drop-down, with two new widget tests. This makes one more release commit, so the checks above must be repeated for it.
- **After the deploy, Claude Desktop still showed the old form,** because it keeps a copy by address and the address never changed. Each widget's address now holds a fingerprint of its content, and the earlier addresses still answer, with today's widget. Two tests cover this. The new form then appeared in Claude Desktop.
- **The order form couldn't save in ChatGPT.** An app without forms gets our question as an answer marked as an error, and ChatGPT gives a widget an error as a failed call. `create_order` now sends the question as a normal answer. Nothing can be saved without the confirmation, as before, and a test checks it. The owner then saved an order (SO-1125) with the form in ChatGPT.
- **CI failed on `13d3d6a`** ([run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52712737560)): the cross-tenant test that lists every address template didn't know the new one for earlier widget addresses. The template holds no company data. The test now names it, and also asks for a widget by another company's ID and is refused.

## What this does not prove

- The browser's console was not read during the browser check.
- Everything ran with a few test users and small companies: nothing here is about load.
- **How well the model picks a tool, as a number.** The evals never ran, so there is no pass rate to compare a later release with.
- **That a person agreed to every change in ChatGPT.** Twice, a refused confirmation code was followed by a valid one 5 to 6 seconds later, and the owner thinks, but isn't sure, that they confirmed twice. The model may have done it by itself.
- Most prompts of the test plan ran on the commits before `badc53f`. In ChatGPT, removing a member was never asked, and the full report was written by ChatGPT itself. In Claude Desktop only a shorter list was run.
- That production refuses a staging token. A test covers another server's token, but production doesn't exist yet. Try it right after the first deploy.
- In the practice rollback nobody signed in on the older version.
