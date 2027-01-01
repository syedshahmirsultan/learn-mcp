# Threat model: Stockroom Inventory (step 21)

Written on 1 January 2027 for sign-in, companies, people, settings, the plan, and the tools for products, stock, suppliers and purchase orders. It starts from the threat model of steps 16 to 20, without the parts that were about sales. The four screens and the `weekly-reorder-review` skill were added the same day (section 3). This is a review of the code and its tests. Nothing has been deployed or attacked from outside. `test/release.test.ts` checks that every risk below names a test that exists.

The rules come from the 2026-07-28 spec: [MCP security best practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices) and [Authorization security considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations).

## 1. What we protect

| Asset | Where it lives | Why it matters |
| --- | --- | --- |
| Company records: settings, products, suppliers, stock and purchase orders | Neon, shared tables or a dedicated database | A leak to another company ends the client relationship |
| Membership and roles | D1 | Whoever controls these controls everything else in the company |
| Access tokens (1 hour), refresh tokens (30 days), browser sessions, signing keys | D1 and the client apps | A stolen token acts as its user |
| Secrets: the two keys of our own, two Stripe keys, database passwords | Worker secrets, Hyperdrive, git-ignored files on the developer's computer | The owner's string bypasses row-level security |
| The plan a company pays for | Neon, written only by Stripe's signed messages | Money |
| Availability and cost | Cloudflare, Neon | All companies share the same quotas |

## 2. Who might attack

| Attacker | What they have | What they want |
| --- | --- | --- |
| A1. Outsider | The public address. Anyone may sign up | Any data, or to use up our quotas |
| A2. User of another company | A valid account and token of their own | Our company's data |
| A3. Curious or careless staff | A valid staff token | What only a manager may do |
| A4. Former or demoted person | Tokens and sessions from before | To keep the access they had |
| A5. Bad or hacked client app | A token the user approved | To do more than the user expects |
| A6. **Author of text we store** | No account needed: a display name, or words copied into a product or supplier name or a note, for example from a supplier's price list | To give the user's assistant instructions |
| A7. Someone with a leaked secret | A key, a `.env` file | Everything |

## 3. Ways in

| Entry point | Who can reach it | Main guard |
| --- | --- | --- |
| `/mcp` | Anyone with a valid token | Signature, issuer, audience and expiry (`src/index.ts`), then membership and role from D1 (`src/tenant/resolve.ts`) |
| Reading tools: `whoami`, `get_company_settings`, `get_my_plan`, `show_stock`, `list_stock_movements`, `list_suppliers`, `list_purchase_orders`, `show_purchase_order`, `show_dashboard`, `open_reorder_form`, and `list_company_members` for managers | Members | Zod input schemas, read-only transactions, row-level security |
| Day-to-day tools: `record_stock_movement`, `record_stock_counts`, `save_draft_order`, `receive_delivery` | Members | Scope, the write limit, and the product locked before its stock changes. No confirmation: see section 5 |
| Managers' stock tools: `place_purchase_order`, `cancel_purchase_order`, `save_products`, `save_supplier` | Managers | Scope, role, the write limit, and a confirmation. Adding a new product or supplier isn't confirmed, because it overwrites nothing |
| Managers' company tools: `invite_member`, `remove_member`, `update_company_settings`, `upgrade_plan` | Managers | Scope, role, the write limit, and a confirmation (not `upgrade_plan`, which only gives a page to open) |
| The `ui://` screens: stock table, reorder form, purchase-order card, dashboard, plan | Members | Their HTML holds no data, and React escapes text. They reach the server only through the app, as the signed-in user, with every check a call of the model gets: hiding a button is a courtesy, not a guard. A message they put in the chat is fixed text from our code, and a note to the model holds only an order number and its state, never a name from the records (`widgets/shared/`) |
| The skill `weekly-reorder-review` (`skill://stockroom/...`) | Members whose app has `inventory:read` | One fixed file from git, the same for every company, with no company's data in it. It gives no rights: each call it suggests is checked like any other. It tells the model to treat names and notes as data, and never to place an order by itself. An app may ask the user to approve it again whenever its text changes, because its digest changes (`test/skills.test.ts`) |
| Durable Objects `UserState` and `CompanyUsage` | Only our own Worker | Names built from verified IDs (`src/state/index.ts`) |
| Sign-in: `/api/auth/*`, `/.well-known/*`, our pages | Anyone | Better Auth, rate limits per IP address, exact redirect addresses |
| The description of a client app (CIMD) | Anyone who starts a sign-in | Public HTTPS only, limits on size and time, no redirects (`src/auth/cimd-fetch.ts`) |
| `/api/stripe/webhook` | Anyone | Stripe's signature, at most 5 minutes old. The company comes from our own record of the checkout. The work runs as the `billing` role, which can't read settings |
| `/plans`, `/api/billing/*` | A signed-in browser; paying is for managers | Our own origin only, role read again on each call |
| Scripts and deployment | The developer | Git-ignored files. The Worker never gets the owner's connection string |

There are no prompts, tasks, events, queues or workflows, so the risks that came with them are gone too.

## 4. The risks, and the test for each

A risk counts as closed only when its test passes.

| # | Risk | Rating without the fix | What stops it | Test |
| --- | --- | --- | --- | --- |
| R1 | A destructive or far-reaching tool runs without the user's yes | Critical | `confirmFirst` (`src/confirm`) asks right before the change | `test/confirmation.test.ts` |
| R2 | Text in the data steers the model into a change | Critical | Such text is marked and kept on one line (`src/untrusted.ts`), and every change it could ask for needs a confirmation | `test/untrusted-text.test.ts`, `test/tool-inputs.test.ts` |
| R3 | Every token can use every tool | High | One scope for each tool | `test/scopes.test.ts`, `test/auth-security.test.ts` |
| R4 | The consent page promises less than the app may do | High | It lists what the requested scopes allow | `test/scopes.test.ts` |
| R5 | Nobody can tell who did what | High | An append-only audit log. A change that can't be recorded isn't made | `test/audit-log.test.ts` |
| R6 | The browser's company pages go around the tools | High | Only the company routes our pages use are open (`BROWSER_COMPANY_ROUTES`) | `test/browser-company-api.test.ts` |
| R7 | A loop uses up what all companies share | Medium | 120 calls and 20 changes a minute for each person, and the plan's monthly limit for each company | `test/rate-limit.test.ts`, `test/plan-limits.test.ts` |
| R8 | A secret leaks through code, logs or answers | Medium | Errors lose rows and secrets before they are logged (`src/redact.ts`); section 7 says how to replace each secret | `test/secrets.test.ts` |
| R9 | Look-alike apps and unverified accounts | Medium | The consent page says that an app chose its own name. An invitation needs a verified email | `test/company.test.ts`, `test/auth-security.test.ts` |
| R10 | One company sees another's data | Medium, with the worst impact | See below | `test/tenancy/` and the files below |
| R11 | An answer is kept in a cache that others read | Medium | Every list and read is marked private | `test/tenancy/cache.test.ts` |
| R12 | Somebody keeps rights they have lost | Medium | Membership and role are read again on every call, also after a confirmation | `test/tenant-access.test.ts`, `test/tenancy/membership.test.ts`, `test/confirmation.test.ts` |
| R13 | A plan is changed without a payment, or for another company | Medium | Only the signed webhook changes a plan | `test/billing-attacks.test.ts`, `test/billing-webhook.test.ts`, `test/billing-checkout.test.ts` |
| R14 | Somebody hides missing goods by changing the stock's history | Medium | The server can only add movements, and the database sets their time. Each one keeps who made it | `test/stock-tools.test.ts`, `test/app-role.test.ts` |
| R15 | The same goods are taken or received twice, when two people act at once | Medium | The product is locked first, and a delivery can't be more than what is still to come | `test/stock-tools.test.ts`, `test/order-tools.test.ts` |
| R16 | A supplier's saved phone number is changed, so that the owner orders from, or pays, somebody else | Medium | Managers only, and the old and the new number are shown before the yes | `test/confirmation.test.ts`, `test/untrusted-text.test.ts` |
| R17 | Our server is made to fetch a private address | Low | Public HTTPS only, no redirects | `test/cimd-fetch.test.ts`, `test/auth-security.test.ts` |
| R18 | Code that failed a check, or that nobody approved, reaches production | High | CI builds only after every check has passed, deploys exactly that build, and waits for the owner's approval. Each of its tokens reaches one Worker | `test/release.test.ts` |
| R19 | A package we depend on has a known hole | Medium | Every version is pinned in `package-lock.json`, and CI stops on a high warning in a package that is deployed | `test/release.test.ts` |

### One company sees another's data

| Attack | What stops it | Test |
| --- | --- | --- |
| A company or user ID as an argument | No tool takes one, and an unknown argument is refused | `test/tenant-access.test.ts`, `test/architecture.test.ts` |
| The other company's real emails and IDs, through every tool | The company comes only from the verified token | `test/tenancy/every-tool.test.ts` |
| The other company's real product and supplier IDs, with both companies in the same tables | The same answer as for an ID that doesn't exist | `test/tenancy/inventory.test.ts` |
| An order line, movement or cost that joins two companies' rows | The company is part of every foreign key, so the database refuses it even for its owner | `test/tenancy/inventory.test.ts` |
| A guessed address | The same answer for "not yours" and "doesn't exist" | `test/tenancy/ids-uris-prompts.test.ts`, `test/leak-gaps.test.ts` |
| An ID shaped like another company's key | The tenant helpers refuse it | `test/tenancy/storage.test.ts`, `test/user-state.test.ts` |
| A query that forgets its company filter | Forced row-level security, and each query filters by itself as well | `test/operations-matrix.test.ts`, `test/query-check.test.ts` |
| A dedicated company served from the shared tables | The router refuses instead (503) | `test/tenant-routing.test.ts` |

Hyperdrive's query caching must be off. It lives outside the code, so no test sees it. Check it by hand after creating the configs.

## 5. How the main guards work

**Who may call a tool.** All of these must pass, in this order:

1. The token is ours: signature, issuer, expiry, and our `/mcp` address as its audience. Otherwise 401.
2. The person is still a member, and in which role. Otherwise 403.
3. The app has the tool's scope. Otherwise 403 `insufficient_scope`, naming it.
4. The person's role allows it. Otherwise the tool's own "403 Forbidden".

| Scope | Opens |
| --- | --- |
| `inventory:read` | `whoami`, `get_company_settings`, `get_my_plan`, `show_stock`, `list_stock_movements`, `list_suppliers`, `list_purchase_orders`, `show_purchase_order`, `show_dashboard`, `open_reorder_form`, and the skill (`skills/list`, `skills/get` and its file) |
| `inventory:write` | `record_stock_movement`, `record_stock_counts`, `save_draft_order`, `receive_delivery` |
| `purchasing:manage` | `place_purchase_order`, `cancel_purchase_order`, `save_products`, `save_supplier` |
| `company:admin` | `list_company_members`, `invite_member`, `remove_member`, `update_company_settings`, `upgrade_plan` |

A scope limits the app, and a role limits the person. A role the database holds but the code doesn't know counts as staff.

**Confirmations.** The user reads what will happen and types a word. The confirmation is sealed with `CONFIRMATION_SECRET` and is good for one company, person, tool and set of arguments, once, for five minutes. If the thing has changed in the meantime, the user is asked again. An app without forms gets a summary and a token instead.

**What isn't confirmed.** The four day-to-day tools run without a question, because a helper with a delivery at the door would stop reading the questions. Each only adds a row to a history that shows who did it, or writes a draft that a manager must confirm later. A wrong figure is put right with a new count.

**The audit log** has one row for a call that reads and two for one that can change data: "started" before it runs, and how it ended. It holds IDs, the tool, the time and the result, never arguments, names or emails. The server can only add rows. Read it with the owner's role, for example in Neon's SQL editor:

```sql
SELECT at, actor_type, actor, action, result, client_id, request_id
  FROM audit_log
 WHERE org_id = '<company id>' AND at > now() - interval '7 days'
 ORDER BY id DESC;
```

## 6. What remains

- In an app without forms, the model makes the second call itself. That proves the summary was made for exactly this call, not that a person agreed.
- Marking text lowers the odds that a model obeys it. It can't rule it out.
- Text hidden in a name or a note could still make a model record a wrong count or movement, because those aren't confirmed. The history shows it, and a new count repairs it.
- Roles are in D1 and records in Neon, so a removal in the moment between the check and the change is missed.
- The server sends no email, so addresses aren't verified at sign-up.
- A call with invalid arguments, or over the limit of 120, isn't in the audit log. Nothing deletes old rows.
- The Cloudflare tools on the developer's computer use a version of `ws` with known ways to crash it (`npm audit`, 1 January 2027: 6 high, all in `cf` and its plugins, none in the deployed Worker). There is no fixed release of the tools yet. Run `npm run dev` only on your own computer, and look again at each update.
- GitHub makes an environment that doesn't exist by itself, without rules. So CI asks GitHub first whether production really waits for a reviewer.
- Somebody with the developer's computer, or the Cloudflare or Neon account, can reach everything.

## 7. Rotating each secret

Run these in your own terminal, in this folder. **Never paste a value into a chat.** Generate a random value with `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`. If a secret has leaked, replace it first and look into it afterwards: deleting the message or the commit isn't enough. Then read the audit log for that time.

Staging and production have different values for all of these. `<name>` is the Worker, `learn-mcp-step-21-staging` or `learn-mcp-step-21`, and `<authDb id>` is that environment's ID in `environments.ts`. The commands below are production's: for staging, use `:staging` in place of `:step-21`, add `:staging` to `hyperdrive:update`, and use the file `.env.step-21-staging`.

| Secret | Where it is | How to replace it | What happens |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | Worker secret, `.dev.vars` | 1. `npx cf workers secrets update BETTER_AUTH_SECRET --worker <name>`. 2. Right after it, delete the signing keys: `npx cf d1 query <authDb id> --sql "DELETE FROM jwks"` | Browser sign-ins end, and access tokens stop working. Between 1 and 2 nobody can get a new token, because the old keys are encrypted with the old secret. Refresh tokens don't depend on it, so connected apps should get a new token by themselves |
| Token signing keys | D1, table `jwks`, encrypted with the secret above | Step 2 above, alone | Access tokens stop working, and new keys are made at the next sign-in or refresh |
| `CONFIRMATION_SECRET` | Worker secret, `.dev.vars` | `npx cf workers secrets update CONFIRMATION_SECRET --worker <name>` | Confirmations of the last five minutes are refused, and the user is asked again |
| `STRIPE_SECRET_KEY` (test mode) | Worker secret, `.dev.vars` | Make a new restricted key in Stripe with Write for Checkout Sessions and Customer portal, and Read for Products, Prices and Subscriptions. Then `npx cf workers secrets update STRIPE_SECRET_KEY --worker <name> --type secret_text`, and delete the old key in Stripe | Nothing stops if the new one is set first. `npm run stripe:setup` asks for the full test key and keeps it nowhere |
| `STRIPE_WEBHOOK_SECRET` | Worker secret, `.dev.vars` | In Stripe, open the webhook and roll its secret, keeping the old one for a few hours. Then `npx cf workers secrets update STRIPE_WEBHOOK_SECRET --worker <name> --type secret_text` | Events that fail in between are sent again by Stripe |
| Password of `stockroom_app` | Hyperdrive, `.env.step-21` | `npm run db:set-app-password:step-21`, then at once `npm run hyperdrive:update` | New database connections fail between the two commands |
| The same, for local work | `.env` | `npm run db:set-app-password` | Restart `npm run dev` |
| The owner's password (Neon) | `.env.step-21`, `.env.dev` | In Neon, choose the branch, then Roles, then Reset password. Put the new connection string in the file | The Worker isn't affected, because it never had this one |
| `NEON_API_KEY` | `.env.test` | Make a new key in Neon, replace it in every step's `.env.test` that uses it, then revoke the old key | Tests can't make their database until the file is updated |
| One person's access | Tokens in their apps | A manager uses `remove_member`, which also revokes their refresh tokens | Their next call is refused |
| Your Cloudflare sign-in | Your PC | Revoke it in Cloudflare's dashboard, then sign in again | The Worker keeps running |

After a rotation, check that `whoami` and `get_company_settings` still work from Claude.

The first row's two steps are tested against the test database (`test/secrets.test.ts`). The others have not been tried.
