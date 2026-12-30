# Verification: step 18, release 1.0.0, commit `13d3d6a`

**Status: in progress, 30 December 2026.** The release commit changed from `300c2a1` to `b6b6437` and then to `13d3d6a`, because the test plan found faults. The results below for earlier commits must be repeated for `13d3d6a`, which is on staging as version `f0084422`. Its [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52712737560) **failed on one test**: the cross-tenant test that lists every address template didn't know the new one for earlier widget addresses. The template holds no company data. The test now names it, and also asks for a widget by another company's ID and is refused. Only the test changed, so the server on staging is the same. Production waits for this page ([RELEASE.md](RELEASE.md)).

Server: staging, https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp

| Level | What must run on the release commit | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`; `bash scripts/check-architecture.sh`; `bash scripts/check-secrets.sh` | Pass: no type errors, 17 of 17 architecture checks, no secret found | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52707594326) |
| 2. Automated tests | `npm run test:server`, with the cross-tenant suites; `npm run test:widgets`; the evals | Tests pass. **The evals have not run**: they need API credits. The prompts of [TEST-PLAN.md](TEST-PLAN.md), by hand, take their place | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52707594326) |
| 3. Browser | The oracle's questions in claude.ai on staging, as two test users | **To be repeated for `b6b6437`.** For `300c2a1`: 10 of 10 matched. The owner drove the browser by hand | [results.md](verification/browser/results.md) and its screenshots |
| 4. Domain | `npm run oracle` on staging: 10 cases, money exact to the cent | Pass: 10 of 10 match, with both cross-tenant cases | [oracle.md](verification/oracle.md), [oracle-results.md](verification/oracle-results.md) |

Step 17's results don't count here. They are about another commit and another server.

## What failed and what I changed

- **Three server tests failed in a full run on my computer,** before the commit: the connection to the test database dropped, and one test took longer than its limit. All of them passed when run again without a change to the code, and in CI for this commit.

- **The order form couldn't save on a new connection** (test plan, prompt 11). The connection could only read, and a form can't ask for more. Opening the form now needs `sales:write`, so the app asks first. Tested again on staging: it asked for the permission, and then the form opened.
- **The orders table cut off its Total column,** and said "1 matching orders". Both are fixed in `b6b6437`, with a new widget test for the second.
- **The product list in the order form didn't open in Claude Desktop.** It was a text box with suggestions, which that app doesn't show. It is now a normal drop-down, with two new widget tests. This makes one more release commit, so the checks above must be repeated for it.
- **After the deploy, Claude Desktop still showed the old form,** because it keeps a copy by address and the address never changed. Each widget's address now holds a fingerprint of its content, and the earlier addresses still answer, with today's widget. Two tests cover this. That a new address really makes the app load the form again is still to be seen on staging.
- **The order form couldn't save in ChatGPT.** An app without forms gets our question as an answer marked as an error, and ChatGPT gives a widget an error as a failed call. `create_order` now sends the question as a normal answer. Nothing can be saved without the confirmation, as before, and a test checks it. This is one more release commit, so the checks must be repeated for it.

## What this does not prove

- The browser's console was not read during the browser check.
- Everything ran with a few test users and small companies: nothing here is about load.
- To be completed when the test plan is done.
