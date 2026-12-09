# Step 06 notes

Live `/mcp` URL: https://learn-mcp-step-06.shahmirsultan-learn-mcp.workers.dev/mcp

## Branches, roles and Hyperdrive

| | Production | Development |
| --- | --- | --- |
| Neon branch | `step-06` (from `step-05`) | `step-06-dev` (from `step-06`) |
| Used by | the deployed Worker, through Hyperdrive config `learn-mcp-step-06` | `npm run dev`, connecting directly (`.env`) |
| Owner role (migrations, seed) | `neondb_owner`, `.env.step-06` | `neondb_owner`, `.env.dev` |
| Connector role (the Worker) | `stockroom_app`, password set by `npm run db:set-app-password:step-06` | `stockroom_app`, password set by `npm run db:set-app-password` |

**Two roles.** `neondb_owner` owns the tables and runs migrations from my machine. The Worker uses `stockroom_app`, created in migration `0006_app_role.sql` with `NOBYPASSRLS`. It can `SELECT` the sales and staging tables and `INSERT` into `orders` and `order_items`, and nothing else: no `UPDATE`, `DELETE` or `TRUNCATE`, no DDL, no `schema_migrations`, no `copy_demo_sales`. I made it in SQL, not the Neon console, because console and API roles join `neon_superuser`, which has `BYPASSRLS`. On step-06-dev, `neondb_owner` shows `rolbypassrls = true` for exactly that reason. `test/app-role.test.ts` fails if `stockroom_app` ever has `BYPASSRLS` or belongs to any role.

## What pooling changes

Before this step, every tool call opened a brand-new connection to Neon: a TCP connection, TLS and a Postgres login, a few round trips across the internet, before the first query ran. A Worker can't keep a connection between requests, so a busy server paid that cost on every call. Many calls at once could also run Neon out of connections.

With Hyperdrive, the Worker's `connect()` reaches a Hyperdrive pool close to where the Worker runs. That pool keeps a small set of warm connections open to Neon and lends one out for each transaction. The setup cost is paid once by the pool, not on every call. Neon sees a few long-lived connections instead of one per request, and the password lives in Hyperdrive, not in the Worker. The code barely changed: `src/db/client.ts` still makes a new `Client` per call, but it connects to `env.HYPERDRIVE.connectionString`, and `end()` returns the connection to the pool.

Two consequences:
- Hyperdrive points at Neon's **direct** host (no `-pooler`). Pooling twice adds nothing.
- A pooled connection is shared between requests, so a session setting such as `SET app.tenant_id` could leak into the next request on the same connection. That's why the company will be set with `set_config('app.tenant_id', $1, true)` inside each transaction (prompt 6). It ends with the transaction.

## Why Hyperdrive's query caching is off

Hyperdrive can cache the results of read queries. Its cache key is the query text and its parameters. It doesn't see the session or transaction state the query ran in. From prompt 6 on, which company a query sees is decided by `app.tenant_id`, set in the transaction, not written in the query. So company A and company B can send the identical `SELECT ... FROM orders` and expect different rows. A cache that only sees the text would hand B the rows it cached for A (book lesson 19.9). I created the config with `--caching-disabled`, and `npx wrangler hyperdrive get <id>` shows `"caching": { "disabled": true }`.

## Paging and summaries (prompt 4)

- `list_orders` returns one page of orders (20 by default, 50 at most), newest first, with filters for date range, customer and product. It pages with a **cursor**, not an offset. The cursor remembers the last order's date and id, and the next page asks for orders that sort after it. So adding an order while someone pages doesn't skip or repeat rows, and the `(org_id, order_date)` index jumps straight to the right place. The cursor also carries a fingerprint of the filters, so a cursor from one search is refused if it's used with different filters. Each page also gives the number and revenue of **all** matching orders, so the model can answer "how many" or "how much" without paging through everything.
- `get_sales_summary` totals by month, product or customer for any date range. It returns the overall totals, the number of groups and at most `limit` rows, so a long range still fits in the model's context.
- Both reuse `src/sales/totals.ts`, the same grouping SQL that `answer_business_question`'s `monthly_revenue`, `top_products` and `best_customers` now use. A test checks that the two tools return identical months.

## Writing an order (prompt 5)

`create_order` takes a customer's email, 1 to 20 lines of product name and quantity, and an optional date (default today, never in the future). Everything happens in **one transaction** (`withTransaction` in `src/db/client.ts`):
1. Find the customer and the products by email and name, in my company only.
2. Take the next order number, `SO-<n>`. An advisory lock makes two orders created at the same moment take turns, so they never get the same number.
3. Insert the order, then all its lines in one statement, each with `unit_price` copied from the product's **current** `list_price`. That's the step 5 design: the price paid is frozen on the line, so a later price change never rewrites old orders.
4. `COMMIT`. If anything throws before that, `ROLLBACK`, and nothing is saved. A test throws right after the inserts and checks that the counts didn't change.

Validation is strict. The input schema is a `strictObject`, so an unknown field such as a made-up `unit_price` is an error, not silently dropped. Every limit has its own message, and a duplicate product, a future date, an unknown customer or an unknown product returns a clear error that ends with "Nothing was saved."

Annotations: `readOnlyHint: false` (it writes), `destructiveHint: false` (it only adds rows), `idempotentHint: false` (two calls make two orders), `openWorldHint: false`. Because it isn't idempotent, a database failure returns a message that says the order may or may not have been saved, and tells the model to check with `list_orders` before trying again.

## Row-level security (prompt 6)

**Policies.** Migration `0007_row_level_security.sql` turns row-level security on and **forces** it on all ten tables that hold company rows: the five sales tables and the five staging tables. Each table gets one policy for every command and every role, with `USING` and `WITH CHECK` both set to `org_id = current_setting('app.tenant_id', true)`. With no company set, that setting is NULL (or '' after an earlier transaction set it locally), so a query sees no rows and can write none. It fails closed.

**forTenant.** `src/db/tenant.ts` is the only way the tools reach Neon. It runs `BEGIN [READ ONLY]`, then `set_config('app.tenant_id', $1, true)` with the company from the verified token as a parameter, then the tool's queries, then `COMMIT`. `true` makes the setting local to the transaction, so a pooled Hyperdrive connection never carries it into the next request. Every tool and the `sales://schema` resource use it. The queries also still filter by `org_id` themselves (see the query check below).

**One honest catch: FORCE and the owner on Neon.** `FORCE` makes the policies apply to the table's owner. But on Neon the owner, `neondb_owner`, is in `neon_superuser`, which has `BYPASSRLS`, and `BYPASSRLS` beats even `FORCE`. So the owner still sees every row. The seed script sets the company anyway (`set_config` in a transaction, like `forTenant`), and so does `db:anomalies`. Copying the demo data is the one job that has to read another company, and it only works because the owner bypasses RLS. That's why it runs from my machine as the owner, never in the Worker. The connector role `stockroom_app` has no `BYPASSRLS`, so for the Worker the policies always apply. The query check below relies on that owner bypass.

**The gaps from lesson 19.10** (`test/leak-gaps.test.ts`):
- *Not found.* `create_order` gives the same "No customer with the email ..." or "No product named ..." whether the row doesn't exist or belongs to another company. Both look up only my company, and a test compares the two messages.
- *SECURITY DEFINER functions.* There are none the connector can run. Such a function runs as its owner and would skip RLS. `copy_demo_sales` isn't one, and the connector can't execute it anyway (migration 0006).
- *Views.* The connector can read no view that isn't `security_invoker`, and no materialized view. There are none today, and the test fails if one is added.
- *TRUNCATE.* RLS doesn't apply to it. Neither `stockroom_app` nor the owner has it on any table.
- *Caching.* Hyperdrive query caching is off (prompt 3).
- *Logs and errors.* `logFailure` logs only a database error's SQLSTATE code and the constraint, table and column names, never the message or detail. Postgres quotes row values in those, for example `Key (org_id, email)=(...)`. The model only ever gets a fixed, recoverable message.

## Which check catches which bug

I planted each bug, ran the checks, recorded what happened, then removed it.

| Planted bug | Data matrix (`test/data-matrix.test.ts`) | Query check (`test/query-check.test.ts`) | Also caught by |
| --- | --- | --- | --- |
| 1. Policy with `WITH CHECK (true)` | **Caught.** "refuses to write a row for another company": the insert of a company B order while acting as A succeeded | Not its job | `leak-gaps`: the policy no longer matches |
| 2. `list_orders` querying through `withDb` instead of `forTenant` | **Caught.** "list_orders: sees its own data": A got 0 orders instead of 119, because no company was set, so RLS hid everything (it failed closed) | **Caught** by the static part: `src/tools/list-orders.ts` imports `db/client` | |
| 3. Totals SQL with no `o.org_id = $1` | **Not caught.** All 37 matrix tests passed: RLS still hid company B's rows, so every answer looked right | **Caught.** Six tests failed (`monthly_revenue`, `top_products`, `best_customers`, and `get_sales_summary` by month, product and customer). Run as the owner, which bypasses RLS, those queries returned every company's rows | |

Why both are needed:
- The **matrix** tests the database's guard. It acts as company A against every table and every tool and checks two things: none of company B's data comes back, and all of A's does. That second part is what catches bug 2.
- The **query check** tests our own guard. It runs every query function the tools use twice for A: once as the connector through `forTenant` (RLS on), and once as the owner (RLS bypassed). It requires identical results, so a query that leans on RLS alone fails, naming the query. Without it, bug 3 would sit unnoticed until a later migration dropped a policy, or someone connected with a role that bypasses RLS.

## How I confirm requests go through Hyperdrive

- `wrangler dev` prints `env.HYPERDRIVE ... Hyperdrive Config`. Locally it connects straight to step-06-dev, with no pool or cache.
- `test/app-role.test.ts` checks that the Worker's connection runs as `stockroom_app`, the role only Hyperdrive and `.env` know the password for.
- After deploying: the Hyperdrive config's **Metrics** tab in the Cloudflare dashboard shows queries and connections.

## Reflection

I learned in depth about row-level security and its drawbacks, like the gaps in it, and learned about different things: how this all works and how you can build top-class software. I learned about these security permissions, rules and stuff like that for the first time. Hyperdrive was hypercomplex, and so was a transaction. These terms seemed difficult to understand at the start, but after discussing them with Claude and GPT, trying to understand them and reading the book, I understood. In the future, I will try to implement this in every piece of software I build, because these security practices are very good and very essential for building great, secure software.