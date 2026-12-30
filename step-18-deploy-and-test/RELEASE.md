# Release checklist

Copy this list into the pull request or the notes of each release, and tick it there. The owner ticks the approvals. **Stop at the first box that can't be ticked.**

The order matters. Everything is checked on staging **before** the merge, because a merge to `main` starts the release, and CI refuses a commit that is no longer the newest one on `main`.

## 1. Prepare

- [ ] The change is in the approved [plan.md](plan.md). If not, the plan is changed and approved first
- [ ] The version in `package.json` went up, by the rule at the top of [CHANGELOG.md](CHANGELOG.md)
- [ ] `CHANGELOG.md` says what changes for users, the migrations and the known problems
- [ ] Each new migration only adds, and works with the version that is live now. Removing something waits for a later release
- [ ] A change to a Durable Object **class** (new, renamed or deleted) is a release of its own. It can't be split, and there is no rollback to before it
- [ ] All tests, the typecheck, the architecture check and the secrets check pass
- [ ] Committed. This is the **release commit**: `________`

## 2. The gate, on staging

From [Agentic Application Verification](../docs/agentic-app-verification.md). Run all of it again for every release, on the release commit.

- [ ] New migrations run on staging: `npm run db:migrate:all:staging`
- [ ] The release commit is on staging: `npm run deploy:staging`
- [ ] The cross-tenant tests passed for this commit, and the oracle's cross-tenant cases pass against staging
- [ ] **Level 4, business answers:** `npm run oracle`. Every case matches
- [ ] **Level 3, the browser:** the oracle's widget questions in claude.ai with Claude in Chrome, as the two test users. You sign in yourself. The screenshots are in `verification/browser/`
- [ ] The [client test plan](TEST-PLAN.md): all of it for the first release, and later what the release changed, in every app
- [ ] [VERIFICATION.md](VERIFICATION.md) has these results and names the release commit
- [ ] Only evidence changed after the release commit. This prints nothing:

  ```
  git diff --name-only <release commit> HEAD -- . ":!VERIFICATION.md" ":!REVIEW.md" ":!TEST-PLAN.md" ":!CHANGELOG.md" ":!NOTES.md" ":!plan.md" ":!RELEASE.md" ":!verification" ":!evals/results.md" ":!*.png"
  ```

- [ ] The release is reviewed against [REVIEW.md](REVIEW.md), and **no blocking finding is open**

After any fix: a new release commit, the affected checks again, and new evidence.

## 3. Release

- [ ] Write down the version that is live now, to go back to: `npm run traffic -- production` → `________`
- [ ] A copy of production's data to go back to: note the time, `________` UTC. Neon can restore the branch to that moment, within your plan's history
- [ ] Merged to `main`. CI passed every check, deployed to staging and the evals passed
- [ ] New migrations run on production: `npm run db:migrate:all:step-18`
- [ ] **The owner approves** the production job on GitHub. This uploads the version, and section 4 gives it traffic

## 4. Gradual rollout

**The first release** has no older version to share the traffic with, so you deploy it by hand and it goes to 100% at once.

**From the second release on,** new code gets a part of the requests first:

1. When you approve the production job, CI uploads the kept build **without sending it any traffic**. The job's log shows the new version's ID.
2. Move the traffic, always with the old version first:

| Step | Command | Wait at least | Go on when |
| --- | --- | --- | --- |
| 10% | `npm run traffic -- production <old>=90 <new>=10` | 30 minutes, with 20 or more tool calls | Section 5 shows nothing worse than before |
| 50% | `npm run traffic -- production <old>=50 <new>=50` | 1 hour | The same |
| 100% | `npm run traffic -- production <old>=0 <new>=100` | 24 hours of watching | The same |

- Cloudflare picks the version again for **every request**, so one chat can meet both. That is why both must work with the same database, the same messages and the same confirmations.
- Each user's draft and each company's events (Durable Objects) are on one version at a time, and move once.
- With only a few users, 10% can be no calls at all. Make the 20 calls yourself with the test company.
- **Skip the split and go to 100%** only for a change to a Durable Object class, which Cloudflare can't split, or for an urgent security fix. CI can't upload a class change: deploy that release by hand with `npm run deploy:production`.

## 5. What to watch

Compare with the same hours before the release. [OBSERVABILITY.md](OBSERVABILITY.md) says where each thing is.

| When | Look at | Go back when |
| --- | --- | --- |
| First 5 minutes | `whoami`, one chart and one table in claude.ai and ChatGPT, as the test company | One of them fails |
| First 30 minutes | Logs: `event = tool_call` and `result = error`, by tool and by version | More than 1 in 100 calls, or the same new `error_type` twice |
| | Logs: requests with status 5xx, and 401 or 403 from people who could sign in before | Any 5xx that repeats, or several people can't get in |
| | Traces: `tools/call`, `db connect` and `db transaction` | The usual call takes twice as long as before |
| First day | Queues: the two `-dlq` queues, and how many messages wait | Anything new in a `-dlq` |
| | Workflows: reports with an error, or stuck in one step | A step fails that worked before |
| | Logs: the share of `tool_error`, `forbidden` and `asked` | Not a reason by itself. A jump often means that a description confuses the model |
| Always | **Any sign of one company's data in another company** | **At once, without waiting for a second case** |

The numbers are starting points for a small service. The owner may change them.

## 6. Rollback

Going back is faster than fixing. **First go back, then look for the cause.**

1. Find the last good version: `npm run traffic -- production`. The first deployment in the list is the one that runs now.
2. Go back: `npm run traffic -- production <last good version>=100`.
3. Check `whoami`, one chart and one table, and that the errors stop.
4. Write down what happened in `CHANGELOG.md` and `VERIFICATION.md`, and tell the affected customers.
5. Fix it on a branch, and start again at section 1. Don't approve the old CI run again.

**What a rollback doesn't do**

- It doesn't undo a migration, bring back data or take back a sent event. A wrong write needs its own repair.
- It can't go back past a change to a Durable Object class, or to a version whose queue or KV namespace was deleted.
- Cloudflare can refuse it when a secret has changed since. Find out why before you use `--bypass-deployment-checks`.
- Cloudflare keeps the last 100 versions.

**Practise it on staging before the first production release,** and write down how long it took: **3 seconds each way, on 30 December 2026.** Staging went from `cb424cd8` back to `f0084422` at 10:43:13 UTC, and forward again at 10:43:38. Its logs show that each version really answered. Checked on the older version: the server answered and asked for a sign-in. `whoami`, a chart and a table were not tried on it.

## 7. Finish

- [ ] 100% for 24 hours with nothing from section 5
- [ ] `CHANGELOG.md` has the date and the live version's ID
- [ ] The release commit is tagged in GitHub Desktop
- [ ] What was learned is in `NOTES.md`
