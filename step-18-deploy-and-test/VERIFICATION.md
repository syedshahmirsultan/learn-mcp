# Verification: step 18, release 1.0.0, commit `________`

**Status: not verified yet.** Staging isn't deployed, and there is no release commit. This page is filled in on the way through [RELEASE.md](RELEASE.md), and production waits for it.

Server: staging, https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev/mcp

| Level | What must run on the release commit | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`; `bash scripts/check-architecture.sh`; `bash scripts/check-secrets.sh` | Not run on the release commit yet | |
| 2. Automated tests | `npm run test:server`, with the cross-tenant suites; `npm run test:widgets`; the evals | Not run on the release commit yet | |
| 3. Browser | The oracle's questions in claude.ai on staging, as two test users | Not run yet | |
| 4. Domain | `npm run oracle` on staging: 10 cases, money exact to the cent | Not run yet | |

Step 17's results don't count here. They are about another commit and another server.

## What failed and what I changed

Nothing to report yet.

## What this does not prove

To be written with the results.
