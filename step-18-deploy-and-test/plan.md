# Production plan: Stockroom sales server (step 18)

**Status: approved by the owner on 29 December 2026.** No domain was named, so production starts on its `workers.dev` address. If the work later has to leave this plan, the plan is changed and approved again first.

**Changed and approved again on 29 December 2026:** (1) the section on setting up the CI/CD pipeline was added. (2) After the owner's approval, CI only uploads the production build, without traffic, and the owner moves the traffic by hand: 10%, 50%, then 100% (RELEASE.md). The reason: a new fault then reaches a few calls first, and not every customer at once. The first release goes to 100%, because there is no older version yet.

## In short

- **Three environments from one `cloudflare.config.ts`:** development on your computer, and staging and production as two separate Workers on Cloudflare.
- **Nothing is shared between them:** each has its own sign-in database, business database, settings store, Durable Objects, queues, Workflow and secrets.
- **What exists already becomes production.** `learn-mcp-step-18` and its resources were made when the step was copied. Staging is new.
- **It fits the free plans.** The custom domain is the only thing that can cost money.

## Decisions for you

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | **Custom domain.** Do you own a domain, and may it be added to this Cloudflare account? The account has none now, and `cf deploy` can only attach a name under a domain that is active there. | If you own one, use it from the first deploy. If not, start on `workers.dev`, and leave `domains` ready in the config. See [Domain](#domain). |
| 2 | **Development only on your computer,** with no deployed dev Worker? | Yes. It saves a D1 database and a Hyperdrive config, and nobody else needs to reach it. |
| 3 | **Staging and development start with empty databases,** filled with demo sales, instead of a copy of production? | Yes. A copy would put customers' data in staging. |

## The three environments

| | Development | Staging | Production |
| --- | --- | --- | --- |
| Mode | `development` | `staging` | `production` |
| Command | `npm run dev` | `npm run deploy:staging` | `npm run deploy:production` |
| Purpose | Writing code | Checking a release | Real users |
| Worker | runs locally | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Address | `http://localhost:8787` | `https://learn-mcp-step-18-staging.syedshahmirsultan1.workers.dev` | Your domain, or `https://learn-mcp-step-18.syedshahmirsultan1.workers.dev` |
| Sign-in (D1) | local file | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Business data (Neon branch) | `step-18-dev` | `step-18-staging` | `step-18` |
| Hyperdrive, caching off | none, direct connection | `learn-mcp-step-18-staging` | `learn-mcp-step-18` |
| Settings (KV) | local | `learn-mcp-step-18-staging-settings` | `learn-mcp-step-18-settings` |
| Durable Objects `UserState`, `CompanyEvents` | local | the staging Worker's own | the production Worker's own |
| Queues, each with a `-dlq` | local | `learn-mcp-step-18-staging-order-imports`, `learn-mcp-step-18-staging-events` | `learn-mcp-step-18-order-imports`, `learn-mcp-step-18-events` |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Secrets | `.dev.vars` | its own two | its own two |

- **Workers AI** (the embeddings) has no local version, so all three call Cloudflare's. It keeps no company data for us.
- **Durable Objects** belong to a Worker, so a second Worker name already gives staging its own.
- **Queues and Workflows** belong to the account, so their names must differ. A shared queue would send staging's messages to production's consumer.
- **The tests** run in a fourth mode, `test`, which uses the development settings and its own temporary database, as now.

## Configuration

1. `cloudflare.config.ts` becomes a function of `mode`. One table holds what differs: names, IDs, address and domain. Everything else is written once, so staging and production can't drift apart.
2. **An unknown mode is an error.** A typing mistake can't deploy anything.
3. **`npm run deploy` goes to staging.** Production has its own command. This matters because plain `npx cf deploy`, without `--mode`, uses `production`. So deploy only with the npm scripts.
4. `accountId` is set to the second account, so a deploy while you are signed in to the first one fails.
5. Preview URLs stay off in every environment.
6. Four places in the code assume one environment and must change:
   - `scripts/hyperdrive.ts` and `scripts/verify-email.ts` read IDs out of the config file as text. They must be told which environment.
   - `scripts/oracle.ts` reads one server address. It must be able to check staging.
   - `src/observe/spans.ts` shortens queue names and must know the staging names.

**One build for each environment.** The build contains its environment's names and IDs, so a staging build can't be deployed to production. CI therefore builds both from the same commit in one run, keeps both, and later deploys the kept production build with `--prebuilt`, without building again.

## Domain

The address is part of the sign-in: a token is made for one address only. **Changing it later means that everybody signs in and connects again.** That is why decision 1 comes before the first production deploy.

**With a domain:**
- Production gets `domains: ["mcp.<your-domain>"]`. `cf deploy` creates the DNS record and the certificate.
- `BETTER_AUTH_URL` becomes that address, and production's `workers.dev` address is switched off, so there is one way in.
- Staging stays on `workers.dev`.
- The full name appears in public certificate logs, so it shouldn't contain anything private.

**Without a domain:** production uses its `workers.dev` address, and `domains` stays empty with a comment that says how to fill it. The custom domain is then the one part of this step that is not done, and `NOTES.md` will say so.

## Secrets

| Secret | Where it is kept | Who sets it |
| --- | --- | --- |
| `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET` | Worker secrets, different values in staging and production | You, in your own terminal, at each first deploy |
| Password of `stockroom_app` | Hyperdrive, one config for each environment | You run `hyperdrive:create` |
| Neon owner connection strings | `.env.step-18`, `.env.step-18-staging` and `.env.dev`, all git-ignored | Scripts write them, and the Worker never gets them |
| Cloudflare API token for CI (instruction 4) | A GitHub secret, limited to what a deploy needs | You |

- **New owner passwords.** A Neon branch starts with its parent's owner password. So `step-18` now has the same one as `step-17`. Each of the three branches gets its own.
- **File names matter.** `cf` loads `.env.staging` and `.env.production` by itself in those modes, so the owner's connection strings never go into files with those names.
- Before each commit, `git status` and a search for secrets confirm that only the `.example` files are included.

## Databases

- **Production** is the `step-18` branch. It was made from `step-17`, so it holds the old demo companies' rows. Nobody can sign in to those companies here, because the sign-in database is new.
- **Staging and development** are new branches from the empty `main`. All 21 migrations run on each from the start, which also tests them. Both get the second database for a company with dedicated storage, `tenant_enterprise_1`, as production has. As in step 17, no deployed Worker is connected to that database yet.
- **Migrations run on staging first,** then on production just before its deploy, after you approve.
- **Every migration must also work with the version before it.** Add first, and remove in a later release. A rollback changes only the code: it doesn't undo a migration or bring back data.

## What will be created

| What | New | In use after this | Free limit |
| --- | --- | --- | --- |
| D1 databases | staging | 8 | 10 per account |
| Hyperdrive configs | staging | 8 | 10 per account |
| Neon branches in `learn-mcp-2` | staging, development | 8 | 10 per project |
| Queues | 4 for staging | 26 | 10,000 per account |
| KV namespaces | staging | 8 | not a concern here |
| Workers | production and staging | 8 | 100 per account |

Steps 19 and 20 need one more each of D1, Hyperdrive and Neon, which brings all three to 10. The capstone will need another place or a clean-up of graded steps.

## Order of work

| # | Work | Who |
| --- | --- | --- |
| 1 | Approve this plan and answer the three decisions | You |
| 2 | Finish the copy: tests green, production's Hyperdrive ID in the config, first commit | Claude, then you commit |
| 3 | Change the config, the scripts and the four places above. Run the typecheck, the architecture check and all tests | Claude |
| 4 | Create the staging and development resources, run the migrations, set new owner passwords | Claude |
| 5 | Create the staging Hyperdrive config, and send its ID | You |
| 6 | Test development on your computer, with sign-in | Claude and you |
| 7 | Review and commit | You |
| 8 | First staging deploy, with its secrets. Sign up two test companies | You |
| 9 | Load demo sales into staging. Check sign-in, one import, one report, one event and the cross-tenant cases | Claude and you |
| 10 | First production deploy, with its secrets | You, after step 9 passes |

The client test plan and the release checklist follow in instructions 5 and 6. Two things to know now:

- **The eval gate** needs paid Claude API credits. Until there are some, and a baseline is saved in `evals/tool-choice-baseline.json`, CI stops before production.
- **Production approval** is a GitHub environment that waits for you. CI refuses to go on if that rule is missing.

## Setting up the CI/CD pipeline (instruction 4)

The workflow is `.github/workflows/step-18-checks.yml`. Do these once, in this order. Type every secret value on the site itself, never in a chat.

1. **First deploys by hand,** staging and then production (steps 8 to 10 above). CI can't do these, because a new Worker needs its own two secrets with its first version, and CI's tokens can't create Workers.
2. **The eval user.** On staging, sign up one user for CI only, with an email address you don't use elsewhere and a long random password. The user must belong to exactly one company, with the demo sales loaded and embedded: the evals ask about those.
3. **Two Cloudflare tokens,** one for each Worker: the role **Workers Editor** on `learn-mcp-step-18-staging` only, and on `learn-mcp-step-18` only. Cloudflare says that a deploy with bindings needs nothing more. If the first run is refused at the queues, add **Queues Edit**.
4. **GitHub, Settings > Environments.** Make `staging` and `production`, and limit both to the branch `main`.
   - `staging`: `CLOUDFLARE_API_TOKEN`, `ANTHROPIC_API_KEY`, `EVAL_USER_EMAIL`, `EVAL_USER_PASSWORD`
   - `production`: its own `CLOUDFLARE_API_TOKEN`, and yourself under **Required reviewers**. Leave "Prevent self-review" off, or you can't approve your own merge.
   - `NEON_API_KEY` and `NEON_PROJECT_ID` are repository secrets, as in step 17.
5. **The baseline.** The first run on `main` deploys to staging, runs the evals and stops, because there is nothing to compare with. Read the table on the run's page. If you accept the scores, copy them into `evals/tool-choice-baseline.json`, commit and merge.

**For every release:** run new migrations on staging before the merge, and on production before you approve. CI doesn't run them, because it has no owner's connection string.

## How we will know that it works

- `npm run dev`, staging and production each show their own address in the sign-in details at `/.well-known/oauth-protected-resource/mcp`.
- A token from staging is refused by production with 401, and the other way round.
- An order, a setting and a report made in staging don't appear in production.
- A message in a staging queue is handled by the staging Worker.
- A build with an unknown mode fails.
- The cross-tenant tests pass, and steps 12 to 17 still answer as before.

## Risks

| Risk | What we do |
| --- | --- |
| A production deploy by mistake | `npm run deploy` goes to staging, and every production deploy needs your approval |
| Staging uses a production resource by mistake | A test compares the two configurations, and fails if they share an ID or a name |
| The function form of the config breaks the generated types | The typecheck runs directly after that change, before anything else is built on it |
| Staging and development use up Neon's free compute, which all branches of the project share | Neon pauses idle databases. Watch the usage on its dashboard |

## Sources

Read on 29 December 2026: Cloudflare's pages on [modes and prebuilt deploys](https://developers.cloudflare.com/cf/projects/#modes), [cf in CI](https://developers.cloudflare.com/cf/ci/), [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/), [rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/), and the limits of [D1](https://developers.cloudflare.com/d1/platform/limits/), [Hyperdrive](https://developers.cloudflare.com/hyperdrive/platform/limits/), [Queues](https://developers.cloudflare.com/queues/platform/limits/) and [Workers](https://developers.cloudflare.com/workers/platform/limits/); and [Neon's plans](https://neon.com/docs/introduction/plans). The numbers in use were read from your accounts the same day.
