# The boundaries of this server

Five rules about which part of the code may do what. They exist so that a change can be judged by the lines it crosses, even when nobody reads every line of it.

The owner decided each rule on 28 December 2026, and the two lines about billing on 1 January 2027. An agent may propose a change to a rule, but the owner decides. **Never change a rule and the code it governs in the same commit.**

Check them with `bash scripts/check-architecture.sh`. The numbers below are the ones it prints.

## The shape

```text
  the AI app
      |
  src/index.ts        sign-in, and the tenant context (src/tenant)
      |
  src/server.ts       builds the server, hands out queues and workflows
      |
  tools, resources, prompts, skills, widgets
      |                      |
  src/db/tenant.ts      src/state, src/company
  one transaction,      Durable Objects and KV,
  one company           named for one company
      |
  src/sales, src/reports, src/imports, src/events   (the SQL)
```

## Rule 1. One module opens transactions and sets the tenant

- Only `src/db/tenant.ts` opens a transaction, calls `set_config` or changes the database role. (1b)
- Only `src/db/client.ts` imports the Postgres driver as code. Other files may import its types. (1a)
- **Exception:** `src/evals/run-retrieval.ts`, the search quality test, sets the tenant too. So no server code may import `src/evals`. (1c)
- `src/db/tenant.ts` also holds the webhook's company lookup. A message from Stripe has no signed-in user, so the company has to be found before it can be set. The lookup returns a company ID and nothing else.

**Why:** row-level security protects a query only when the right company is set. With one place to set it, there is one place to get right.

## Rule 2. The tenant helpers build every name

- Only `src/tenant/context.ts` writes a name that starts with `org:`. (2a)
- Only `src/state/index.ts` opens a Durable Object, and only `src/company/settings.ts` uses the KV cache. (2b, 2d)
- Both take the name from `tenantKey` or `tenantObjectName`. (2c, 2e)

**Why:** a Durable Object and a KV key have no row-level security. The name is the only thing that keeps two companies apart.

## Rule 3. Secrets are read where they are used, and nowhere else

| Secret | Read only in |
| --- | --- |
| `BETTER_AUTH_SECRET` | `src/auth/index.ts` |
| `CONFIRMATION_SECRET` | `src/confirm/seal.ts` |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | `src/billing/stripe.ts` |
| Hyperdrive connection strings | `src/db/router.ts`, `src/db/tenant.ts` |

Tools, resources, prompts, skills and widgets never read `env`, not even for something harmless. `src/server.ts` hands them what they need. (3a, 3b, 3c)

**Why:** code that can read `env` can reach the database and skip rule 1.

## Rule 4. Which folder may import which

| Folder | Must not import | Check |
| --- | --- | --- |
| `src/tools`, `resources`, `prompts`, `skills`, `widgets` | The driver, or anything in `src/db` except `src/db/tenant` | 4a |
| `src/sales` (the SQL) | `src/db`, `src/tools` | 4b |
| `src/db`, `src/tenant` | tools, resources, prompts, skills, widgets, `src/sales` | 4c |
| `widgets/` (runs in the browser) | Anything in `src` | 4d |
| Everything outside `src/tools` | `src/tools`, except `src/tools/errors.ts`. Only `src/server.ts` imports the tools | 4e |

**Why:** a tool can't skip the tenant step, a query can't choose its own company, and no server code ends up in the browser.

**Known untidiness:** the shared error code lives in `src/tools/errors.ts` although queues and reports use it too. Moving it out would let 4e forbid everything. The owner chose to leave it for now.

## Rule 5. No company or user ID as input

No tool, resource or prompt takes a company or user ID, under any common spelling. Both come from the verified sign-in. `src/tools/whoami.ts` may name them, because it returns them. (5)

`test/architecture.test.ts` checks the same on the lists the running server sends, `whoami` included.

**Why:** an ID that the model can fill in is an ID that a hidden instruction can fill in.

## What the check cannot catch

It reads text, line by line. It misses a name that is put together or hidden, a tool that reaches the driver through a helper, and an allowed file that does the wrong thing. The top of the script has the full list. The tenancy tests and the query check cover what the server really does.

`scripts/` and `db/` are outside these rules. They run on a developer's computer with the owner's connection, never in the Worker.
