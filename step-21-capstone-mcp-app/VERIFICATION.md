# Verification: Stockroom Inventory, DRAFT, no commit yet

**Status: drafted on 1 January 2027. Nothing below counts until it ran on the commit that is tagged.** Staging has been live since 1 January 2027, and production since 2 January 2027. Levels 3 and 4 have not started. The four levels: [Agentic Application Verification](../docs/agentic-app-verification.md).

Commit: `________`. Server: staging, `https://learn-mcp-step-21-staging.syedshahmirsultan2.workers.dev/mcp`

| Level | What must run on that commit | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `npm run typecheck`, `bash scripts/check-architecture.sh`, `bash scripts/check-secrets.sh`, and the owner's own reading of the diff | Not run on a commit yet | CI run: |
| 2. Automated tests | `npm test`, with the cross-tenant tests, and the 25 prompts in three apps | Not run on a commit yet | CI run: , [NOTES.md](NOTES.md) |
| 3. Browser | The oracle's questions in a real browser against staging, as test users A and B only | Not started | `verification/browser/` |
| 4. Domain | `npm run oracle`: every case compared with the owner's own answer | Not started. The owner has to choose the cases | [oracle.md](verification/oracle.md), `verification/oracle-results.md` |

## How level 3 is run

- **The browser:** to be chosen by the owner, with the reason here.
- The owner signs in to both test accounts. Claude never types a password.
- Claude asks each question in a new chat, and writes down what it saw: the figures on the screen, the tool, errors in the console, and a screenshot without email addresses.
- **Claude changes no code during levels 3 and 4,** and none afterwards until the owner has read the mismatches.

## The mismatches

| # | Level | Case | The oracle says | What was seen | The owner's decision |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

## What failed and what I changed

Nothing yet on a commit.

## What this does not prove

- Everything runs with made-up companies of 6 and 9 products, and a few users. It says nothing about thousands of products, or about many people at once.
- Payments: Stripe runs in test mode only, and the tests answer for Stripe themselves. One test payment on staging, on 2 January 2027, moved a company to Pro. Cancelling wasn't tried.
- No real shop has used it.
