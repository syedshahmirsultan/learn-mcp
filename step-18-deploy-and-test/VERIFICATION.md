# Verification: step 18, release 1.0.0, commit `300c2a1`

**Status: in progress, 30 December 2026.** Levels 1, 3 and 4 are done. Level 2 lacks the evals, and the test plan that takes their place is still open. Production waits for this page ([RELEASE.md](RELEASE.md)).

Server: staging, https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp

| Level | What must run on the release commit | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`; `bash scripts/check-architecture.sh`; `bash scripts/check-secrets.sh` | Pass: no type errors, 17 of 17 architecture checks, no secret found | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52565706382) |
| 2. Automated tests | `npm run test:server`, with the cross-tenant suites; `npm run test:widgets`; the evals | Tests pass. **The evals have not run**: they need API credits. The prompts of [TEST-PLAN.md](TEST-PLAN.md), by hand, take their place | [CI run](https://github.com/syedshahmirsultan/learn-mcp/actions/runs/52565706382) |
| 3. Browser | The oracle's questions in claude.ai on staging, as two test users | Pass: 10 of 10 match. The owner drove the browser by hand | [results.md](verification/browser/results.md) and its screenshots |
| 4. Domain | `npm run oracle` on staging: 10 cases, money exact to the cent | Pass: 10 of 10 match, with both cross-tenant cases | [oracle.md](verification/oracle.md), [oracle-results.md](verification/oracle-results.md) |

Step 17's results don't count here. They are about another commit and another server.

## What failed and what I changed

- **Three server tests failed in a full run on my computer,** before the commit: the connection to the test database dropped, and one test took longer than its limit. All of them passed when run again without a change to the code, and in CI for this commit.

## What this does not prove

- The browser's console was not read during the browser check.
- Everything ran with a few test users and small companies: nothing here is about load.
- To be completed when the test plan is done.
