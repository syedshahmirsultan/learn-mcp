# TENANCY.md: how Stockroom keeps its companies apart

Status: decided 2026-12-09, before any step 07 code changes. This record covers the tenancy model, why it was chosen, and the plan for giving every part of the server one tenant context.

Sources: the Neon guide [Multitenancy with Neon](https://neon.com/docs/guides/multitenancy) and book lessons [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/) and [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/).

## 1. The three models compared

| | **Shared schema + row-level security** | **Schema per tenant** | **Database (or Neon project) per tenant** |
| --- | --- | --- | --- |
| **What it is** | One set of tables. Every row carries `org_id`, and RLS policies compare it with `app.tenant_id`, which is set per transaction. | One Postgres schema per company (`org_a.orders`, `org_b.orders`) in one database. The connection's `search_path` picks the company. | Each company gets its own database, or its own Neon project with its own compute. |
| **Isolation** | Logical. A query that forgets its `WHERE org_id` still sees only the current company's rows, because Postgres enforces the policy (fails closed). The gaps that remain are keys and unique constraints across companies, error messages and counts, roles that bypass RLS, views without `security_invoker`, and `TRUNCATE` (19.10). | Logical. There is no per-row guard: a wrong or stale `search_path` silently reads another company's tables, so it fails open. | Physical. The connection itself decides the company, so a mix-up in routing is the main risk. It is the strongest separation, and the only model where noisy neighbours are fully removed. |
| **Cost per extra company** | A few rows. Near zero. | A set of tables. Low money cost, but the catalog grows. | A database and, on Neon, its own compute and Hyperdrive config. Neon says idle projects are cheap thanks to scale-to-zero, but each one is still a bill line and a plan slot (Launch includes 100 projects, Scale 1,000). |
| **Migrations** | Run once. | Run once per schema. Thousands of schemas strain the catalog and make a failed migration partial. | Run once per database, with a catalog of databases and their schema versions. A failure part-way leaves a mixed fleet, so you need a runner that retries and records versions. |
| **Noisy neighbours** | One company's heavy queries slow everyone on the shared compute. Mitigate with per-company rate limits (18.12 rule 5), statement timeouts and paginated tools. | Same as shared: one compute. | None between databases on separate compute. Several databases on one compute still share it. |
| **Backups and restore** | Point-in-time restore rewinds every company at once. Restoring one company means exporting its rows from a restored branch, through the connector role with that company set (19.10). | Same compute and PITR as shared. Neon notes per-schema restore is limited. | Restore one company's project instantly, without touching anyone else. Its own backup schedule is possible. |
| **Compliance** | Hardest to argue: all companies' data sit in one table in one region. Fine for most small customers with a clear isolation test suite. | No real gain over shared schema. Neon does not recommend it for SaaS. | Easiest to argue: per-company region (data residency), per-company deletion and export, separate credentials. |
| **Fit for Stockroom** | Many small distributors and retailers, each with modest data. | No advantage that the other two don't give better. | A few large or regulated customers that pay for it. |

**Note on the sources.** Neon's guide recommends a project per customer where possible, because Neon makes it cheap. The book (19.7) says to start every company in shared tables and move one only for a reason you can write down. Both agree that a database per tenant gives the strongest isolation and per-tenant restore. They differ on the default. We follow the book's default, for the reasons below, and keep Neon's model for the enterprise tier.

## 2. Decision

1. **Shared tier (default): shared schema with row-level security.** This is what step 6 built: `org_id` on every business row, `ENABLE` and `FORCE ROW LEVEL SECURITY`, `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`, the company set per transaction by `forTenant`, the connector role `stockroom_app` without `BYPASSRLS`, and Hyperdrive caching off. Every new company starts here.
2. **Enterprise tier: a dedicated Neon database behind its own Hyperdrive config.** A company moves only for a reason written into the `tenants` table's notes:
   - a contract requires its data in a named region, or separate from other customers;
   - its size or load would slow the shared tier;
   - it needs its own backup and restore schedule, or single-company restore.

   The dedicated database runs the **same numbered migrations** and keeps RLS on. The tenant router picks the connection, and the policies stay as a second guard against routing mistakes.
3. **Rejected: schema per tenant.** It costs as much to operate as a database per tenant, it fails open on a wrong `search_path`, and it gives no per-company restore.
4. **For the bootcamp (built at instruction 4):** the dedicated database is `tenant_enterprise_1`, a second Neon database on the same branch (`step-07`, and `step-07-dev` locally). It has its own Hyperdrive config, `learn-mcp-step-07-enterprise-1`, with caching off, bound as `HYPERDRIVE_ENTERPRISE_1`. It uses the same connector role, `stockroom_app`. **What this does and doesn't prove:** it gives separate tables, a separate migration history and separate routing, so a routing mistake shows up in the tests. It still shares the branch's compute, so it doesn't remove noisy neighbours, and its point-in-time restore is the branch's. For a paying enterprise customer, the same code points `HYPERDRIVE_ENTERPRISE_1` at a Neon project of its own, in its own region, which is Neon's recommended model.

**What this means for the code:** tools never know the tier. They call one helper with the tenant context, and the tenant router returns the right database client.

## 3. Where the tenant comes from (one context per request)

Rule (book 18.10): **the company comes only from the verified token.** No tool, resource or prompt takes an `org_id` or `user_id` as input.

Today (from step 6), `src/index.ts` verifies the JWT, reads `sub` and `org_id`, looks up the role in D1 with `roleInCompany` on **every** request, and passes a `Caller { userId, orgId, role }` to `createServer`. A removed member is refused with 403 on the next call. Step 07 turns this into a tenant module:

```ts
interface TenantContext {
  orgId: string;      // from the verified token, re-checked against membership each request
  userId: string;     // token `sub`
  role: CompanyRole;  // read from the member table on this request, never from the token
  tier: "shared" | "dedicated"; // from the tenants table (cached in KV)
  requestId: string;  // for logs and, later, the TenantEnvelope
}
```

- `resolveTenant(request, claims, env)` is built once per request in `index.ts`, in place of the inline code. It refuses with 401 if the token names no company and 403 if the user is no longer a member.
- Helpers: `tenantKey(ctx, ...parts)` gives `org:<orgId>:...` for KV keys and cache entries. `tenantObjectName(ctx)` gives `org:<orgId>:user:<userId>` for Durable Objects in step 11. The `TenantEnvelope` type (`{ orgId, userId, requestId }`) is for queue messages, Workflow params, tasks and events in steps 12 to 15.
- `forTenant(ctx, fn)` asks the tenant router for the database client (shared or dedicated Hyperdrive), then keeps step 6's single transaction with `set_config('app.tenant_id', $1, true)`. Only the tenant module opens a transaction or sets the tenant.

### How routing works (instruction 4)

- **`tenants` table** (migration 0008, in the shared database): `org_id`, `tier` (`shared` or `dedicated`), `db_binding` and `reason`. A dedicated row must name a binding and give a written reason. No row means shared, so a sign-up needs nothing. The table has row-level security like every company table. The connector can read only its own company's row, and only the owner role can change a tier (`npm run db:set-tenant[:step-07]`). That script refuses to move a company that already has orders in the database it would leave, because it doesn't copy data.
- **Placement lookup:** `resolveTenant` reads the company's row once per request, at the same time as the membership check. If the row can't be read, or names a binding the Worker doesn't have, the request gets a 503. It never falls back to the shared tables.
- **Tenant router** (`src/db/router.ts`): `forTenant` asks it for the connection string, either `HYPERDRIVE` or a binding from an allow-list (`DEDICATED_BINDINGS`). Both tiers still set `app.tenant_id` per transaction, so row-level security guards a dedicated database too.
- **Tools never know the tier:** a test reads the source of every tool, resource, prompt and sales file. It fails if any of them imports the router, names a Hyperdrive binding, reads `placement`, or reads `tier`. The one exception is `whoami`, which shows the tier to the user.
- **Migrations:** `npm run db:migrate:all[:step-07]` runs the same numbered files on the shared database first, then on every dedicated one. It stops if the `tenants` table routes a company to a database it doesn't list. The tests migrate both databases from 0001, and one test checks that both have the same versions and checksums.
- **Cost:** each request makes one extra small read, the tenants row. Through Hyperdrive that's a pooled connection. Caching it in KV, with the cache cleared by `db:set-tenant`, is a later option. It was left out for now because a stale routing entry would send queries to the wrong database.
- **Lesson from migration 0009:** PostgreSQL ignores `ALTER DEFAULT PRIVILEGES IN SCHEMA ... REVOKE` for a table owner's own privileges, so the new `tenants` table came with `TRUNCATE` for its owner. The leak-gap test caught it, and 0009 revokes it. From now on, a migration that creates a table revokes `TRUNCATE` on it itself.

### Settings, companies and members (instruction 5)

- **Settings** live in `company_settings` (migration 0010). It holds currency, fiscal year start month, sales threshold, and who changed them and when. The table sits in each tenant database, under the same row-level security. A company with no row has no settings, and `get_company_settings` says so rather than inventing defaults (book lesson 19.11). Reads try Workers KV first, under `tenantKey(ctx, "settings")` (`org:<orgId>:settings`, namespace `learn-mcp-step-07-settings`, 5-minute TTL). `update_company_settings` is admin-only. It writes to Neon, then deletes the key. KV is eventually consistent, so another Cloudflare location may serve the old values for up to about a minute. That's acceptable for settings. Roles and membership are never cached.
- **`list_my_companies`** shows each company's name, the user's role and which one this connection is for, with no IDs. It never switches company: to work in another, the user reconnects and picks it.
- **`invite_member` and `remove_member`** are admin-only. Better Auth's organization endpoints need a signed-in browser session, and an MCP call only has an OAuth token. So these tools write the same rows through Better Auth's database adapter, always for `ctx.orgId`, after checking `ctx.role` themselves. `remove_member` refuses to remove the caller. It also deletes the removed person's OAuth consent for this company and revokes their refresh tokens for it, while their other companies are untouched. Removal takes effect on the next request, because membership is re-read every time. Both tools say "not a member" in the same words whether the email has no account at all or belongs to another company.
- **Accepting** happens in a browser, on `/accept-invitation?id=...`, a page served by this Worker. The invitee signs in there, and the page calls Better Auth's own `/organization/accept-invitation`.

**Limit: the server sends no email.** `invite_member` returns a link for the admin to pass on themselves. With `requireEmailVerificationOnInvitation: true`, an invitation is accepted only by a **signed-in user whose verified email matches the invited address**. Because the server sends no verification email, nobody becomes verified on their own. Until an email sender is added, the operator stands in for it. They check outside the app that the person owns the address, then run `npm run auth:verify-email[:remote] -- person@example.com`. Without that step, every invitation stays pending. This is deliberate: accepting without a verified email would let anyone who signs up with someone else's address take their invitation, and their seat in the company.

## 4. Every place the server touches company data, and how each gets the context

| Place | Touches | Today | Plan |
| --- | --- | --- | --- |
| `whoami` (tool) | Nothing in Neon, only shows the caller | Reads `caller` | Read `ctx`, and add the tier. |
| `list_company_members` (tool, admin) | D1 `member` and `user` tables | Role check, then a D1 query bound to `caller.orgId` | Use `ctx.role` (fresh from this request) and `ctx.orgId`. Move the role check into one `requireRole(ctx, "admin")` helper that returns the same 403-style error everywhere. |
| `describe_schema` (tool) | Neon catalog and row counts | `forTenant(caller, ...)` | Use `forTenant(ctx, ...)` through the router. Counts stay inside the company's transaction (19.10, gap 2). |
| `answer_business_question` (tool) | Neon sales | `forTenant` plus `org_id` filters | Same, through the router. |
| `compare_designs` (tool) | Neon flat and normalized sales | `forTenant` plus `org_id` filters | Same, through the router. |
| `list_orders` (tool) | Neon orders, **pagination cursor** | `forTenant` plus `org_id`. The cursor holds position and a filter fingerprint, but **not the company or user**. | Done (instruction 7): the cursor carries the company in its fingerprint (version 2), and a cursor from another company is refused (18.12 rule 4). |
| `get_sales_summary` (tool) | Neon sales | `forTenant` plus `org_id` filters | Same, through the router. |
| `create_order` (tool, writes) | Neon orders and lines, in one transaction | `forTenant` (read-write) plus `org_id` | Same, through the router. `WITH CHECK` stops a write into another company. |
| `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` (instruction 5) | D1 membership and invitations, Neon `company_settings`, KV | Done | Built on `ctx`. The admin tools use `requiresRole`. Settings are stored in Neon under RLS and cached in KV under `tenantKey(ctx, "settings")`, with the cache cleared on update. |
| `stockroom://schema` (resource) | Neon catalog and counts | `forTenant(caller, ...)` | Through the router. Its result depends on the caller, so mark it `cacheScope: "private"`. |
| `review_sales` (prompt) | No data itself: it builds text that tells the model which tools to call | Takes no caller | No change needed. The tools it names carry `ctx`. Register it with `ctx` anyway, so a future prompt that reads data can't skip the context. |
| **Workers KV** | `SETTINGS_CACHE` (`learn-mcp-step-07-settings`) | Done (instruction 5) | The only key is `tenantKey(ctx, "settings")`. It is cleared on update. |
| **Logs** (`logFailure`, `[db]` errors) | Error shape only, no rows | Has no company or request ID | Log one line per tool call with `orgId`, `userId`, `requestId`, tool, outcome and duration. Never tokens, inputs, rows, SQL or connection strings (18.12 rule 6, 19.10 gap 6). |
| **Auth (D1)** | Organizations, members, OAuth tokens and consents | Company is chosen on the consent page, membership is re-checked when minting, and `org_id` is sealed into the token | Unchanged. Removal and demotion already take effect on the next call, because the role is read every request. |
| **Migrations** (`scripts/migrate-all.ts`) | Every tenant database | Done (instruction 4) | `npm run db:migrate:all[:step-07]` runs the same numbered migrations on the shared database, then on every dedicated one, and checks the `tenants` table routes no company to an unknown database. |

## 5. Known limits (to keep honest)

- `app.tenant_id` is a setting, not proof of identity. Whoever holds the `stockroom_app` password can set any company. The real boundary is three things together: the token check, the single place that sets the company (`forTenant`), and Hyperdrive keeping that password out of the Worker (19.10).
- Removal takes effect on the next request, because the role is read every time, not when the token expires. A request already running finishes.
- The shared tier has noisy neighbours until per-company rate limits arrive (planned for step 11 with Durable Objects).
- The server sends no email. An invitation can only be accepted by a signed-in user whose verified email matches it (instruction 5).

## 6. Isolation test results

Suite: `test/tenancy/`, run by `npm test` (the copied Vitest config picks up everything under `test/`). Each run gets its own throwaway Neon branch with **two** databases, shared and dedicated, both migrated from 0001.

**The two companies** (`test/tenancy/companies.ts`):

- **A** is on the shared tier. It has the demo sales in the shared database, plus a customer, product and order marked `Zalpha`, and an admin and a member.
- **B** is on the dedicated tier, with its own database behind `HYPERDRIVE_ENTERPRISE_1`. It has the demo sales plus `Zbravo` rows in that database, company settings (AED, threshold 424242) that are also warm in KV, and an admin and a member.

Each check searches everything the attacker gets back for any of the victim's secrets: company ID, user IDs, emails, customer email, product, order number and marker. A secret the attacker typed into the request themselves isn't counted, because an error that repeats your own input isn't a leak.

**Results (2026-12-09): 27 of 27 checks pass. Every attempt to reach the other company failed.**

| Attack | What was tried | Result |
| --- | --- | --- |
| **Every tool**, both directions (A→B and B→A), as admin and as member (`every-tool.test.ts`) | All 14 tools, with the other company's IDs added as `org_id`, `orgId`, `tenant_id` and `user_id`, and with its customer email, product, member email and order number as real inputs. A check fails the suite if a tool is ever listed without an attack. | No secret returned. Afterwards B's members, invitations, orders and settings were unchanged. Tools with strict schemas refuse the extra fields, and the others ignore them. |
| **Strangers' errors** | `remove_member` and `create_order` with B's real member and customer, compared with made-up ones | The same text either way, so nothing reveals that B's people exist |
| **Guessed order IDs** (`ids-uris-prompts.test.ts`) | B's real `list_orders` cursor used by A, hand-made cursors with B's real order ids and dates (version 1 and 2), and searches for B's order number, customer and product | Cursors are refused ("another company"), and searches come back empty. **Fixed during this step:** `list_orders` cursors were not tied to a company. They now carry the company in their fingerprint (version 2). Even before the fix, a forged cursor could only page within the caller's own orders, because of the `org_id` filter and RLS. |
| **Resource URIs** | `resources/list` and templates for both companies. `sales://schema` read as A. Nine guessed URIs naming B: schema variants, `sales://orders/<B id>`, `notes://…`, `note://…`, `kv://org:<B>:settings` and `stockroom://companies/<B>/settings` | Same list for both, and no templates. The schema shows A's own counts. Every guessed URI got "not found". (The notes server ended at step 4, so no note URIs exist any more. These guesses check that none came back.) |
| **Prompts** | `review_sales` as A and as B, with an `org_id` argument, and a made-up prompt name containing B's ID | Identical text for both companies, with no company data in it. The extra argument is ignored, and the unknown prompt returns an error. |
| **KV keys** (`storage.test.ts`) | A reads settings while B's are cached. A gets, updates and gets again, compared with a snapshot of every key under `org:<B>:`. A key part shaped like `x:org:<B>:settings` | A sees its own "not set". B's keys are byte-for-byte unchanged. The forged key part is refused. |
| **WHERE removed** | `SELECT count(*)` with no WHERE on **every** table with an `org_id` (read from the catalog, so new tables are covered): A routed into B's dedicated database, and A in the shared database next to other companies. `UPDATE company_settings` with no WHERE. An INSERT naming B's `org_id`. No company set at all. | 0 of B's rows in every table, while B's rows are really there. The UPDATE changed only A's row, with B's threshold still 424242. The INSERT was refused by RLS. With no company set, 0 rows. |
| **Switching company** (`membership.test.ts`) | A token signed by the server for A's user but naming B. The tool list checked for any switch, set, change or select company tool. In the browser, `/organization/set-active` to B. | 403 for tools, resources and prompts. No switch tool exists. `set-active` is refused. |
| **After removal** | A member removed with `remove_member`, and an admin deleted from D1, both with tokens that haven't expired | 403 on the very next request for `tools/list`, `tools/call`, `resources/read` and `prompts/get`. The person's own other company keeps working. |

**What these tests don't cover:**

- Timing side channels (19.10 gap 7, accepted at this size).
- A leaked `stockroom_app` password, which can set any company (section 5).
- The deployed Worker. These checks ran locally against Neon. The cross-company prompts in Claude and ChatGPT come at instruction 8.
