# Review rules

**Status: DRAFT of 29 December 2026, waiting for the owner's approval. No release may be reviewed with it before that.**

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

> **Release** 1.0.0, commit `________`, reviewed on ________ by ________
>
> | # | Mark | Finding | Evidence | Status |
> | --- | --- | --- | --- | --- |
>
> **Rules that passed:** … **Not checked, and so blocking:** …
>
> **Recommendation:** release, or don't release yet. **The owner's decision:** ________, on ________
