# Release checklist

Copy this list into the pull request or the notes of each release, and tick it there. The owner ticks the approvals. **Stop at the first box that can't be ticked.**

The order matters. Everything is checked on staging **before** the merge, because a merge to `main` starts the release, and CI refuses code that is no longer the newest on `main`.

## 1. Prepare

- [ ] The version in `package.json` went up
- [ ] The commit message says what changes for users, the migrations and the known problems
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
- [ ] **Level 3, the browser:** Claude drives a real browser against staging, as the test users only. You sign in yourself. The screenshots are in `verification/browser/`
- [ ] **The 25 prompts** in claude.ai, Claude Desktop and ChatGPT ([evals/README.md](evals/README.md)): all of them for the first release, and later what the release changed. The results are in NOTES.md
- [ ] [VERIFICATION.md](VERIFICATION.md) has these results and names the release commit
- [ ] Only evidence changed after the release commit. This prints nothing:

  ```
  git diff --name-only <release commit> HEAD -- . ":!VERIFICATION.md" ":!NOTES.md" ":!RELEASE.md" ":!verification" ":!evals/results.md" ":!evals/app-results.json" ":!*.png"
  ```

- [ ] You have read the mismatches in VERIFICATION.md, and **none that blocks the release is open**

After any fix: a new release commit, the affected checks again, and new evidence.

## 3. Release

- [ ] Write down the version that is live now, to go back to: `npm run traffic -- production` → `________`
- [ ] A copy of production's data to go back to: note the time, `________` UTC. Neon can restore the branch to that moment, within your plan's history
- [ ] Merged to `main`. CI passed every check and deployed to staging
- [ ] New migrations run on production: `npm run db:migrate:all:step-21`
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
- Each user's rate limit and each company's monthly count (Durable Objects) are on one version at a time, and move once.
- With only a few users, 10% can be no calls at all. Make the 20 calls yourself with the test company.
- **Skip the split and go to 100%** only for a change to a Durable Object class, which Cloudflare can't split, or for an urgent security fix. CI can't upload a class change: deploy that release by hand with `npm run deploy:production`.

## 5. What to watch

Compare with the same hours before the release. [OBSERVABILITY.md](OBSERVABILITY.md) says where each thing is.

| When | Look at | Go back when |
| --- | --- | --- |
| First 5 minutes | `whoami`, the stock table and the dashboard in claude.ai and ChatGPT, as the test company | One of them fails |
| First 30 minutes | Logs: `event = tool_call` and `result = error`, by tool and by version | More than 1 in 100 calls, or the same new `error_type` twice |
| | Logs: requests with status 5xx, and 401 or 403 from people who could sign in before | Any 5xx that repeats, or several people can't get in |
| | Traces: `tools/call`, `db connect` and `db transaction` | The usual call takes twice as long as before |
| First day | Logs: lines about the Stripe webhook, and Stripe's own page for it | A message fails again and again |
| | Logs: the share of `tool_error`, `forbidden` and `asked` | Not a reason by itself. A jump often means that a description confuses the model |
| Always | **Any sign of one company's data in another company** | **At once, without waiting for a second case** |

The numbers are starting points for a small service. The owner may change them.

## 6. Rollback

Going back is faster than fixing. **First go back, then look for the cause.**

1. Find the last good version: `npm run traffic -- production`. The first deployment in the list is the one that runs now.
2. Go back: `npm run traffic -- production <last good version>=100`.
3. Check `whoami`, the stock table and the dashboard, and that the errors stop.
4. Write down what happened in `VERIFICATION.md`, and tell the affected customers.
5. Fix it on a branch, and start again at section 1. Don't approve the old CI run again.

**What a rollback doesn't do**

- It doesn't undo a migration, bring back data or take back a sent event. A wrong write needs its own repair.
- It can't go back past a change to a Durable Object class, or to a version whose binding was deleted.
- Cloudflare can refuse it when a secret has changed since. Find out why before you use `--bypass-deployment-checks`.
- Cloudflare keeps the last 100 versions.

**Practise it on staging before the first production release,** and write down how long it took: `________`. (Not done yet for this server.)

## 7. Finish

- [ ] 100% for 24 hours with nothing from section 5
- [ ] `VERIFICATION.md` has the date and the live version's ID
- [ ] The release commit is tagged in GitHub Desktop
- [ ] What was learned is in `NOTES.md`

## 8. Setting up, once

In this order. Type every secret value in your own terminal or on the site itself, **never in a chat**.

| # | What | Who | Done |
| --- | --- | --- | --- |
| 1 | Staging's Neon branch `step-21-staging`, with the migrations and its own passwords | Claude | 1 January 2027 |
| 2 | Staging's Hyperdrive config: `npm run hyperdrive:create:staging -- HYPERDRIVE`. Give Claude the ID it prints | You | 1 January 2027 |
| 3 | The secrets for the first staging deploy, in a git-ignored file `.dev.vars.first-deploy-staging` with four lines (below) | You | 1 January 2027 |
| 4 | The first staging deploy, with that file: `npm run deploy:staging -- --secrets-file .dev.vars.first-deploy-staging`. Then `npm run smoke -- staging` | Claude, after your yes | 1 January 2027, version `502709f0`. Since 2 January `f0d81c03`, with the new prices |
| 5 | The test users and companies, and the sample data ([evals/README.md](evals/README.md)) | You, and Claude loads the data | |
| 5b | Stripe, in test mode: section 9 | You, and Claude deploys | Staging: done, 2 January 2027. A test payment changed the plan to Pro. Cancelling not tried yet |
| 6 | Sections 2 and 3 of this page, then the same three steps for production, with a file of its own and **new** secret values | You and Claude | First deploy: 2 January 2027, version `9591fdf6`, commit `3878c57`, after your yes. Section 2 was not done first, because no real shop uses it yet |
| 7 | Two Cloudflare API tokens, for CI: the role **Workers Editor** on `learn-mcp-step-21-staging` only, and on `learn-mcp-step-21` only | You | |
| 8 | GitHub, **Settings > Environments**: `step-21-staging` and `step-21-production`, each limited to the branch `main`, each with its own `CLOUDFLARE_API_TOKEN`. On `step-21-production`, add yourself under **Required reviewers**, and leave "Prevent self-review" off | You | |
| 9 | `NEON_API_KEY` and `NEON_PROJECT_ID` are repository secrets already, from step 17, if CI for step 20 passes | You | |

The first deploys are made by hand, because a new Worker needs its secrets with its first version, and CI's tokens can't create Workers.

The file of row 3 has these four lines. The first two are random values of their own (`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`). The Stripe ones may stay placeholders until section 9: the server then says that payment isn't set up. Delete the file after the deploy.

```
BETTER_AUTH_SECRET=
CONFIRMATION_SECRET=
STRIPE_SECRET_KEY=not-set-up-yet
STRIPE_WEBHOOK_SECRET=not-set-up-yet
```

## 9. Connecting Stripe, in test mode

Once for staging, and later once for production, with its name in place of `staging`. Use a test mode account or sandbox only. **Never paste a key in a chat.** The commands ask for it and show nothing.

1. `npm run stripe:setup -- staging`, in your own terminal. It asks for the test secret key (`sk_test_...`) and makes the two products, the customer page and the webhook. Run it again after every change of a price.
2. In Stripe, make a **restricted** test key for the server: Write for Checkout Sessions and Customer portal, and Read for Products, Prices and Subscriptions. Nothing else.
3. Give the Worker that key: `npx cf workers secrets update STRIPE_SECRET_KEY --worker learn-mcp-step-21-staging --type secret_text`.3. Give the Worker that key: `npx cf workers secrets update STRIPE_SECRET_KEY --worker learn-mcp-step-21-staging --type secret_text`.
3. Give the Worker that key: `npx cf workers secrets update STRIPE_SECRET_KEY --worker learn-mcp-step-21-staging --type secret_text`.

4. In Stripe, open the new webhook and copy its signing secret (`whsec_...`). Then: `npx cf workers secrets update STRIPE_WEBHOOK_SECRET --worker learn-mcp-step-21-staging --type secret_text`.
5. Deploy, if the prices in the code changed: what runs must ask the price that Stripe has, or checkout refuses.
6. Try it as a test manager: open `/plans`, choose Pro, and pay with Stripe's test card `4242 4242 4242 4242`. The plan changes within a minute. Then cancel under "Manage payment", and see that the plan says when it ends.
