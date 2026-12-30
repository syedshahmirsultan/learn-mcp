# Review rules

**Status: approved by the owner on 29 December 2026.** Only the owner changes these rules, and never during a review.

Every release is reviewed against these rules before the owner approves production. The review looks at the release commit, and at the difference from the last release. For the first release, that is the difference from step 17.

## How a review works

1. The reviewer goes through every rule, and writes **pass**, **not checked** or a finding, with evidence: a file and line, a test, or a command and its result. "Looks fine" isn't evidence.
2. Each finding gets one mark:

| Mark | Meaning | What happens |
| --- | --- | --- |
| **Blocking** | It could harm a customer or leak data, breaks a rule in ARCHITECTURE.md, or leaves the release unproven | No production deploy until it is fixed and checked again |
| **Important** | A real problem that hurts nobody now | Fixed before the release, or the owner accepts it in writing, with a date to fix it |
| **Minor** | Wording, tidiness, a small display fault | Written down. It may wait |

3. **A required check that wasn't run counts as blocking.** So does a rule marked "not checked".
4. When in doubt between two marks, take the heavier one. Only the owner may lower a mark, and the reason is written down.
5. The reviewer doesn't fix anything during the review. After a fix, the affected rules and checks run again, and the evidence is updated.
6. Claude reviews and recommends. **Only the owner approves.** Claude helped to write this code, so for a big release, let a second AI review it too.

## The rules

The mark is the lowest one that a broken rule can get.

### A. It does what the plan says, and nothing else

| # | Rule | Mark |
| --- | --- | --- |
| A1 | Every change in the diff belongs to something in the approved `plan.md` or to a request of the owner | Blocking |
| A2 | Everything the plan promises for this release is there, or is named as not done | Important |
| A3 | If the work left the plan, the plan says why, and the owner approved the new version | Blocking |
| A4 | No bootcamp file (`README.md`, `AGENTS.md`, `.claude/skills/`) and no earlier step changed | Blocking |

### B. Tenant isolation, permissions and secrets

| # | Rule | Mark |
| --- | --- | --- |
| B1 | The company comes only from the verified token. The cross-tenant tests pass, and the oracle's cross-tenant cases pass on staging | Blocking |
| B2 | Every new table has `org_id` and forced row-level security, for reading and for writing | Blocking |
| B3 | Every new name in KV, Durable Objects, queues, logs and caches starts with the company, through the tenant helpers | Blocking |
| B4 | Background work checks the user's membership and role again right before it writes, sends or approves | Blocking |
| B5 | Every tool names its scope, and admin tools check the role on every call | Blocking |
| B6 | Staging and production share no database, queue, secret or test user, and a token of one is refused by the other | Blocking |
| B7 | No secret in the commit, the build, the logs or an error (`scripts/check-secrets.sh`, and reading the diff) | Blocking |
| B8 | CI's tokens can deploy one Worker each, and nothing more | Important |

### C. The boundaries in ARCHITECTURE.md

| # | Rule | Mark |
| --- | --- | --- |
| C1 | `bash scripts/check-architecture.sh` passes: 17 of 17 | Blocking |
| C2 | The reviewer also looks for what the script can't see: a name put together from parts, a helper that reaches the driver for a tool, an allowed file that does the wrong thing | Blocking |
| C3 | No commit changes a rule, or its check, together with the code it governs | Blocking |

### D. Tools, as the model sees them

| # | Rule | Mark |
| --- | --- | --- |
| D1 | No tool, resource or prompt takes a company or user ID | Blocking |
| D2 | A tool that changes or destroys something isn't marked read-only, and a destructive one asks first | Blocking |
| D3 | Schemas are tight: required fields, limits, lists of allowed values, and no unknown fields | Important |
| D4 | Descriptions say when to use the tool and when to use another one, and match what the code does | Important |
| D5 | Errors tell the model what to do next, and show nothing internal | Important |
| D6 | A tool or an input that was removed or renamed raises the first number of the version | Important |
| D7 | The eval's pass rate didn't drop. Without API credits: the prompts of `TEST-PLAN.md`, by hand | Blocking |

### E. The evidence is about this commit

| # | Rule | Mark |
| --- | --- | --- |
| E1 | `VERIFICATION.md` names the release commit, and only evidence changed after it (the command in `RELEASE.md`) | Blocking |
| E2 | All four levels ran again for this commit, on staging where that applies, and each result has a link or a file | Blocking |
| E3 | Failures are written down, with what was changed. "What this does not prove" is honest and up to date | Important |
| E4 | The way back is ready: the last good version is written down, and the migrations work with it. For the first release, a rollback was practised on staging | Blocking |

## The report

Written below for each release, newest first.

> **Release** 1.0.0, commit `badc53f`, reviewed on 30 December 2026 by Claude, which also helped to write the code. No second AI has reviewed it yet (rule 6 above).
>
> | # | Rule and mark | Finding | Evidence | Status |
> | --- | --- | --- | --- | --- |
> | F1 | D7, blocking | The evals never ran, because there are no API credits, so there is no pass rate. The prompts were tried by hand instead: all of them in claude.ai, a short list in Claude Desktop, and all but one in ChatGPT. Most ran on the commits just before this one | [TEST-PLAN.md](TEST-PLAN.md) | Accepted by the owner for this release |
> | F2 | E2, blocking | The browser check was repeated for 4 of 10 cases, and not as Test B. All 10 passed on `300c2a1`, and all 10 pass on this commit without a browser | [results.md](verification/browser/results.md), [oracle-results.md](verification/oracle-results.md) | Accepted by the owner for this release |
> | F3 | B8, not checked, so blocking | CI's Cloudflare tokens don't exist yet, so their limits can't be checked. The first release is deployed by hand and doesn't use them | GitHub lists no environments for the fork | Moved by the owner to before the first release through CI |
> | F4 | D2, important | In ChatGPT the model sends the confirmation itself. Twice a refused code was followed by a valid one 5 to 6 seconds later, and the owner first didn't remember confirming twice. Asked again, the owner thinks they did. The log can't show which, so the model may have confirmed by itself. The tools did ask first, and SECURITY.md (R1) names this weakness | Audit log of staging, 30 December; `src/confirm/index.ts` | Accepted by the owner. To be fixed by 15 January 2027 |
> | F5 | D4, important | In ChatGPT, "Prepare the full sales report" gave a report that ChatGPT wrote itself, twice. It isn't saved and can't be approved | [TEST-PLAN.md](TEST-PLAN.md), ChatGPT, prompt 26 | Accepted by the owner. To be fixed by 15 January 2027 |
> | F6 | A4, blocking | `b6b6437` changed earlier steps: comment lines in the scripts of steps 6 to 17, and one line in step 17's notes. No code changed | `git diff 588c309~1 badc53f`, without step 18 | Closed: the owner made this change on purpose, because of false alarms about secrets |
> | F7 | A2, important | Planned, and not done for this release: a custom domain (none was named), the GitHub environments, and the evals | [plan.md](plan.md) | Closed: named here, as the rule asks |
>
> **Rules that passed:**
>
> - **A1, A3:** every change belongs to the plan or to a fault from the test plan. The plan's one change was approved.
> - **B1:** the cross-tenant tests pass in CI, and oracle cases 12 and 13 on staging. **B2:** no new table, and the 21 migrations are the same as in step 17. **B3, B4:** no new company data in a store, and the background work is unchanged. **B5:** every tool names its scope; `open_order_form` now needs `sales:write`. **B6:** `test/environments.test.ts`, and production has no users. That production refuses a staging token is covered by a test for another server's token, and is to be tried live after the first deploy. **B7:** `check-secrets.sh` found nothing in 333 files, and the diff was read.
> - **C1:** 17 of 17. **C2:** no tool imports the database driver, and the new widget address accepts only a known widget's name. **C3:** ARCHITECTURE.md and its check are the same as in step 17.
> - **D1, D3, D5, D6:** no tool takes a company or user ID. In the changed tools the inputs are the same, and the form no longer shows raw code. No tool or input was removed or renamed.
> - **E1:** only evidence changed after `badc53f`. **E3:** failures and limits are in [VERIFICATION.md](VERIFICATION.md). **E4:** the rollback was practised on staging, 3 seconds each way ([RELEASE.md](RELEASE.md), section 6). There is no new migration.
> - Also: `npm audit` finds no known problem in the packages that run in production.
>
> **Recommendation:** no fault was found that leaks data or harms a customer, but F1 to F5 needed the owner's decision before a release. Claude recommended accepting F1, F2 and F3 for this first release, and F4 and F5 with a date to fix them.
>
> **The owner's decision:** all five accepted, F4 and F5 with 15 January 2027 as the date for a fix, on 30 December 2026. No blocking finding is open.
