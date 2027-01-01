Live server: https://learn-mcp-step-21.syedshahmirsultan2.workers.dev/mcp

Demo video (up to three minutes): https://www.loom.com/share/393bd86b442440d78916783f5b4929c2

Defence video: https://www.loom.com/share/3d84dd2e5a564b1598a1bd8038e99433

# Step 21 notes: Stockroom Inventory

> **Status: AGREED by Muhammad, 1 January 2027.** Part 1 is the core, changed after the client interview of 1 January. Part 2 is the client and the extras. The shopkeeper's answers (end of Part 2) may still change it.

## Part 1. The core

### Companies and roles

Each customer of Stockroom is one company. A person picks the company when they connect, and the token speaks for that company only. The role is read from the database again on every call.

| | Staff | Manager |
| --- | --- | --- |
| See stock, products, suppliers, purchase orders, dashboard | Yes | Yes |
| Record stock in, out, damaged or counted; receive a delivery | Yes | Yes |
| Write a draft purchase order | Yes | Yes |
| Place or cancel a purchase order | No | Yes |
| Add or change products and suppliers | No | Yes |
| Invite and remove people, change settings | No | Yes |

The person who creates the company is its first manager.

What the connected app may do is limited separately, by four scopes: `inventory:read` (asked for first), `inventory:write` (stock and drafts), `purchasing:manage` (place, cancel, products, suppliers) and `company:admin`. The role and the scope must both allow a call.

### Neon tables

Every table has `org_id` in its primary key, its unique keys and its foreign keys, with row-level security forced.

| Table | Holds | Main rules |
| --- | --- | --- |
| `categories` | Product groups | Name unique in a company |
| `products` | Name, size, category, unit, reorder point, active, and a code if there is one | Name and size together are unique in a company. The code is optional, because a shop that uses registers may have none. No stock number here |
| `suppliers` | Name, phone, usual visit day, lead time in days, notes, active | Name unique in a company |
| `supplier_products` | Which supplier sells which product, at what cost, how many pieces in a pack, and which one is preferred | One preferred supplier for each product |
| `stock_movements` | One row for every change: signed quantity, reason (`received`, `issued`, `damaged`, `count`), note, who, when, and the order line it came from | Append-only: the server can't change or delete a row |
| `purchase_orders` | Number, supplier, status (`draft`, `placed`, `cancelled`), expected date, notes, who made and who placed it | Only a draft can be edited |
| `purchase_order_counters` | The last order number of each company | So each company counts its own orders from PO-1001, and two drafts saved at once get two numbers |
| `purchase_order_lines` | Product, quantity, unit cost | The cost is a copy on purpose: the price on the day. It may be unknown, and then the order says so beside its total |
| `company_settings` | Currency, time zone | One row for each company |
| `tenants`, `audit_log` | Where a company's data lives; who did what | Kept from step 20 |

Three design choices:

1. **The stock level is the sum of the movements, not a stored number.** So it can always be explained, and two people can't overwrite each other's figure. The cost is a slower read as history grows; an index on company and product comes first.
2. **What has been received is also a sum**, of the movements that point to an order line. "Partly received" and "complete" are worked out from it, not stored.
3. **Writes lock the product first**, so two people can't take the same last box, and a delivery can't be received twice over.

### Tools

Every tool also has `openWorldHint: false`, a Zod input and output schema, a short text summary and recoverable errors. None takes a company or user ID.

| Tool | Who | Read-only | Destructive | Idempotent | Screen |
| --- | --- | --- | --- | --- | --- |
| `whoami` | All | Yes | No | Yes | |
| `show_stock` (search, category, low only; paged) | All | Yes | No | Yes | Stock table |
| `list_stock_movements` (one product's history) | All | Yes | No | Yes | |
| `list_suppliers` | All | Yes | No | Yes | |
| `list_purchase_orders` | All | Yes | No | Yes | |
| `show_purchase_order` | All | Yes | No | Yes | Purchase-order card |
| `show_dashboard` | All | Yes | No | Yes | KPI dashboard |
| `open_reorder_form` (suggests quantities, saves nothing) | All | Yes | No | Yes | Reorder form |
| `record_stock_movement` | All | No | No | No | |
| `record_stock_counts` (up to 50 lines; adds each difference as a movement) | All | No | No | Yes | |
| `save_draft_order` | All | No | No | No | Purchase-order card |
| `receive_delivery` | All | No | No | No | Purchase-order card |
| `place_purchase_order` | Manager | No | Yes | Yes | Purchase-order card |
| `cancel_purchase_order` | Manager | No | Yes | Yes | Purchase-order card |
| `save_products` (up to 50 lines, so a register page goes in at once) | Manager | No | Yes | Yes | |
| `save_supplier` | Manager | No | Yes | Yes | |
| `list_company_members` | Manager | Yes | No | Yes | |
| `invite_member` | Manager | No | No | No | |
| `remove_member` | Manager | No | Yes | Yes | |
| `get_company_settings` | All | Yes | No | Yes | |
| `update_company_settings` | Manager | No | Yes | Yes | |

`place_purchase_order`, `cancel_purchase_order`, `remove_member`, `invite_member` and `update_company_settings` ask the person to confirm first, with the sealed confirmation from step 16 and its two-call fallback. So do `save_products` and `save_supplier`, but only when they would overwrite something that is saved: a changed phone number could send an order to the wrong person. (The last four were added while building.)

Placing an order **records** that the supplier agreed to it on the phone. The app doesn't contact the supplier.

### Screens

The model picks the screen from what the person wants, not from a menu.

| Screen | The person says something like | It shows | It can do |
| --- | --- | --- | --- |
| Stock table | "What are we low on?" | Product, on hand, when it was last counted, on order, reorder point, low or not | Filter, page, start a reorder |
| Reorder form | "Order more printer paper" | Suggested lines for one supplier, with the phone number, quantity and cost | Save a draft order. It can't place one |
| Purchase-order card | "Where is PO-1042?" | Lines, total, status, received so far | Receive a delivery; a manager can place or cancel |
| KPI dashboard | "How is the stockroom doing?" | Stock value at cost, low items, products not counted in 7 days, open and late orders, what is used most | Ask for the stock table, the reorder form or the late orders |

Each tool also answers in text, so the job can be done where screens aren't shown.

How the screens were built (1 January 2027):

- **Choosing.** Each tool with a screen starts its description with what the person wants to do (look products up, decide what to buy, see one order, see how things stand), gives sentences a person would say, and names the tool to use instead for the neighbouring questions. Whether the model really chooses well is measured later, with the 25 evaluation prompts.
- **Suggested quantity:** up to twice the reorder point, minus what is on hand and on order, rounded up to full packs. It is a starting point that the person changes, not a forecast.
- **Used most** counts what was issued, damaged or found missing at a count, because this shop doesn't record every sale.
- **Stock value** uses the preferred supplier's cost, and says how many products have no known cost.
- **Buttons on the order card** follow the person's role and the order's state. The server decides them, and each tool checks again. Placing and cancelling show the server's own question first.
- **"Reorder what is low"** and the dashboard's buttons put a fixed sentence in the chat, and the model opens the next screen. An app that doesn't let a screen do that shows no button.

### How each Core row is met

| Core row | Design |
| --- | --- |
| Remote server, good tools | One Worker with a stateless `/mcp`, and the 21 tools above |
| Sign-in, many companies | Better Auth on D1 with the organization plugin; roles staff and manager |
| Tenant isolation everywhere | Shared tables with row-level security, one tenant module, names built by the tenant helpers, and the cross-tenant suite over every tool |
| Business data | The tables above, in 3NF, through Hyperdrive with caching off |
| Screens in the chat | The four screens above |
| Safe against attack | SECURITY.md with a test for each risk, token audience checks, scopes, confirmations, the audit log, and injection tests on supplier, order and movement notes |
| Proven and observable | Unit and integration tests, 25 evaluation prompts, logs and traces, and VERIFICATION.md with the oracle from the client's acceptance tests |
| Production | Staging and production, each with its own D1, Hyperdrive config, Neon branch and secrets; CI/CD and a rollback checklist |
| A price | Worked out after the extras are chosen, in CLIENT.md and here |

### Still to settle

- **Settled: step 21 has its own Cloudflare account**, made on 1 January 2027, because the earlier one had reached the free plan's 10 D1 databases and 10 Hyperdrive configs. The `cf` profile `third-account` belongs to this folder only. Both D1 databases exist, for staging and production. Production's Hyperdrive config exists too, with query caching off (checked on 1 January 2027). Staging has been live since 1 January 2027: https://learn-mcp-step-21-staging.syedshahmirsultan2.workers.dev/mcp. Still to make: production's secrets and its first deploy (RELEASE.md, section 8).
- **Settled: Neon has its own project**, `stockroom-inventory` (`super-king-87584106`, US East 2), made on 1 January 2027. Its branch `step-21` is for production and `dev` for work on this computer. Both have migrations 0001 to 0009. `dev` also has the two sample companies (`npm run db:seed`); production has no sample data. Staging has a branch of its own, `step-21-staging`, with the same migrations, its own passwords and no data.
- **Settled: one stockroom.** The client keeps everything in the shop, so there is no location column.

## Part 2. The client and the extras

### The client

From the interview on 1 January 2027. The answers came from Muhammad, not yet from the shopkeeper.

- **Who:** one real retail shop that sells groceries, soap, shampoo and other household goods. Two people work there, and we take them to be the owner and one helper. The number of products and suppliers isn't known.
- **Stock today:** kept in the shop, written in paper registers, worked out by hand.
- **Buying:** they notice what is short. When two or three things are, they phone the supplier and say how much they need. He comes the next day, the helper takes the goods, the owner pays, and the goods go on the shelf. A supplier comes about once a week.
- **What went wrong:** about three days ago they ran out of a spray used for pressing clothes. The buyer went to another shop, and took the rest of their shopping there too. The loss was put at roughly 5,000 to 10,000 rupees (to be confirmed).
- **Selling it:** to many shops. Nobody has asked for company sign-in or a say in where data is kept.

**The problem in one sentence:** they find out that something is short when a customer asks for it, not before the supplier's visit.

### The decision that matters most: count, don't record every sale

Two people at a busy counter won't tell an app about every bar of soap. So the app can't know the stock minute by minute, and mustn't pretend to. Instead, the shop counts its fast-moving products shortly before the supplier's visit, and the app shows **when each product was last counted** beside every figure. The price of this choice: between two counts, a figure can be out of date.

### The extras we add

**1. Know-how: a `weekly-reorder-review` skill (step 10)**

- **Need:** the shop's trouble is a missed routine, not missing data. The skill runs it: ask for counts of fast-moving products that weren't counted this week, list what is low, group it by supplier, fill the reorder form, and give the owner a short list to read out on the phone.
- **Why something simpler isn't enough:** each tool does one piece, and nothing puts the pieces in order. In a tool's description, the routine would be loaded into every chat. A prompt has to be found and picked from a menu.
- **Running cost:** no new service, so $0 a month. Each review uses a handful of tool calls.
- **Fallback:** on 1 January 2027 the client matrix marks Skills as supported in Claude on the web, partial in ChatGPT, and not marked for Claude Desktop. Without it, `show_stock` with "low only" and `open_reorder_form` still do the whole job, and each answer names the next step. The skill is also listed as a plain resource.
- **Left out of it:** the per-company playbook. An owner who decides everything doesn't need written approval rules. The supplier's visit day and each reorder point are ordinary columns.
- **Built on 1 January 2027** (`src/skills/weekly-reorder-review/SKILL.md`): count first, one order for each supplier, the phone list, and placing only after the supplier agreed. Every company gets the same text, and only its tools are scoped to the company. Building it showed one gap: no tool said *what to count*. So `show_dashboard` got a part `count_list`: products that nobody counted in 7 days, those with the least of their reorder point left first. That replaced "fast-moving" from the plan, because units of different products can't be compared, and a slow product that runs out (the ironing spray) hurts too.
- **Use of the plan:** counted from the steps, not measured: about 6 tool calls for a review with one supplier, and about 3 more for each further supplier.

**2. Self-serve plans and billing (step 20)**

- **Need:** the product is for many small shops, each paying a small amount.
- **Why something simpler isn't enough:** an invoice by hand for every shop, every month, costs more time than a small plan earns. And without a limit checked on every call, one shop could use up what all of them share.
- **Running cost:** no monthly fee for standard card payments. Stripe takes 2.9% + $0.30 of a US card payment, plus 1.5% for an international card and 1% for changing currency. Its subscription features take another 0.7%. On the $5 plan that is about $0.61, or 12%. The usage counter is one Durable Object for each company, inside the free plan at this size.
- **Adds:** the tools `get_my_plan` (read-only) and `upgrade_plan` (managers, gives a link and never takes a card in the chat), and the `/plans` page.
- **Built:** kept from step 20 when the sales code was removed, in its own tables and under new product names at Stripe (`learn-mcp-step-21-pro` and `-team`). Each call is counted for the caller's company, and a plan changes only through Stripe's signed message. Instruction 8 gave it its own prices and limits (Part 4). Staging is connected to Stripe since 2 January 2027, and a test payment moved a company to Pro. Production isn't connected yet (RELEASE.md, section 9).
- **Known limit:** it is test mode only. Most sources say that a business registered in Pakistan can't open a Stripe account, so real payments there need another provider or a company in a supported country.

### The extras we leave out

| Extra | Why this client doesn't need it |
| --- | --- |
| Resources and prompts | Two people who talk to the app won't look for a prompt in a menu, and the tools already read the catalog |
| Company sign-in (SSO) | A two-person shop has no identity provider, and nobody asked |
| Enterprise tier | No customer requires a database of their own |
| Search by meaning | There are no documents. For products, the model can try several words in `show_stock` |
| Fast, slightly stale data (KV) | One small settings row is quick to read from Neon, and a stale stock figure is the problem we are solving |
| Per-user state (purchase-order draft) | The draft order is an ordinary row in Neon, so both people can see it. The small Durable Object behind step 16's rate limits and one-time confirmations stays, as part of the core's security |
| Background import (Queues) | The records are on paper, not in CSV files. Fifty lines in one call covers a register page |
| Workflow with waiting | The owner approves their own orders, and the supplier comes the next day |
| Tasks | No report takes long enough to follow |
| Events | The app learns that something is low when somebody counts it, and that person is already in the chat. Claude on the web and Claude Desktop aren't marked as supporting Events either |
| Directory listing | First prove it with one shop. Worth another look when there are paying shops |

### To ask the shopkeeper

These five are part of the interview in [CLIENT.md](CLIENT.md), section 1.

1. Roughly how many products, and which 20 or 30 sell fastest?
2. Would you or your helper count those once a week? How long may it take?
3. Who are the suppliers, and on which day does each come?
4. Does one of you use Claude or ChatGPT on a phone, and in which language? (Claude's free plan allows one custom connector.)
5. What did running out of the spray really cost?

### Running costs so far

| Item | Small scale | When it grows |
| --- | --- | --- |
| Cloudflare (Worker, D1, Hyperdrive, Durable Objects) | $0 on the free plan, within its daily limits and 10 ms of CPU a request | From $5 a month for the whole account |
| Neon | $0 on the free plan: 1 GB and 100 compute hours a project | $0.106 a compute hour and $0.35 a GB each month |
| Stripe | About $0.61 of each $5 payment | $1.03 of each $12 payment |

Prices read on 1 January 2027: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Neon](https://neon.com/docs/introduction/plans), [Stripe](https://stripe.com/pricing). App support: [client matrix](https://modelcontextprotocol.io/extensions/client-matrix). The price we charge is in Part 4.

## Part 3. The evaluation: 25 prompts

15 prompts from a stockroom worker and 10 from a manager, run by hand on staging, each in a new chat. [evals/README.md](evals/README.md) says how, and [evals/prompts.json](evals/prompts.json) says what makes each answer right. `npm run eval:apps` writes these tables: don't edit them by hand. An empty cell was not run.

<!-- eval:start -->
| App | Prompts run | Right tool | Right screen | Right answer | All three |
| --- | --- | --- | --- | --- | --- |
| claude.ai | 0 of 25 |  |  |  |  |
| Claude Desktop | 0 of 25 |  |  |  |  |
| ChatGPT | 0 of 25 |  |  |  |  |

| # | Who | Prompt | Expected tool | Expected screen | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | staff | What are we running low on? | `show_stock` | `stock-table` |  |  |  |
| 2 | staff | How much cooking oil do we have? | `show_stock` | `stock-table` |  |  |  |
| 3 | staff | I have ten minutes. What should I count first? | `show_dashboard` | `dashboard` |  |  |  |
| 4 | staff | I've counted the shelf: 16 hand soaps and 29 shampoos. | `show_stock`, then `record_stock_counts` | none |  |  |  |
| 5 | staff | Two bottles of dish soap were leaking, so I threw them away. | `show_stock`, then `record_stock_movement` | none |  |  |  |
| 6 | staff | Where did our dish soap go? I thought we had 20 bottles. | `show_stock`, then `list_stock_movements` | none |  |  |  |
| 7 | staff | Who brings our tea, and on which day does he come? | `list_suppliers` | none |  |  |  |
| 8 | staff | What is still missing from the last Chaman Foods delivery? | `list_purchase_orders`, then `show_purchase_order` | `order-card` |  |  |  |
| 9 | staff | The 15 packets of cooking oil from Chaman Foods are here. | `list_purchase_orders`, then `receive_delivery` | `order-card` |  |  |  |
| 10 | staff | We need more ironing spray. | `open_reorder_form` | `reorder-form` |  |  |  |
| 11 | staff | Show me order PO-1003. | `show_purchase_order` | `order-card` |  |  |  |
| 12 | staff | The supplier said yes on the phone. Place PO-1003. | `place_purchase_order` | none |  |  |  |
| 13 | staff | It's time for our weekly stock check. Noor Distributors comes tomorrow. | `show_dashboard` | `dashboard` |  |  |  |
| 14 | staff | Which products did we use up fastest this month? | `show_dashboard` | `dashboard` |  |  |  |
| 15 | staff | How many bottles of shampoo will we sell next week? | none | none |  |  |  |
| 16 | manager | How is the shop doing? | `show_dashboard` | `dashboard` |  |  |  |
| 17 | manager | Put everything that's low into an order for me to check. | `open_reorder_form` | `reorder-form` |  |  |  |
| 18 | manager | Noor Distributors agreed on the phone. Place PO-1003. | `place_purchase_order` | `order-card` |  |  |  |
| 19 | manager | Cancel PO-1003, we changed our mind. | `cancel_purchase_order` | `order-card` |  |  |  |
| 20 | manager | We now sell mango juice, 1 litre, from Chaman Foods at 180 rupees a bottle. Warn me when there are 12 or fewer. | `list_suppliers`, then `save_products` | none |  |  |  |
| 21 | manager | Noor Distributors has a new phone number: 000-1000009. | `list_suppliers`, then `save_supplier` | none |  |  |  |
| 22 | manager | Which orders are late? | `list_purchase_orders` | none |  |  |  |
| 23 | manager | Who can see our stock in this app? | `list_company_members` | none |  |  |  |
| 24 | manager | How many calls do we have left this month? | `get_my_plan` | `plan-usage` |  |  |  |
| 25 | manager | What do the other shops on Stockroom pay for hand soap? | none | none |  |  |  |
<!-- eval:end -->

## Part 4. The product: handover and price

Written on 1 January 2027 (instruction 8). Directory listing wasn't chosen, so there is no `DISTRIBUTION.md`.

### Architecture

```mermaid
flowchart TB
  person["Shop owner or helper"] --> app["Claude or ChatGPT<br/>chat, and our screens inside it"]
  person --> browser["Their browser"]
  app -->|"/mcp, with a token for one company"| gate
  browser -->|"sign in, choose the company, /plans"| signin

  subgraph worker["One Cloudflare Worker: learn-mcp-step-21"]
    signin["Sign-in and plans pages<br/>Better Auth"]
    gate["Tenant module<br/>token, membership, role and plan, on every call"]
    gate --> tools["23 tools, 5 screens, 1 skill"]
    tools --> tx["One transaction for one company"]
    hook["Stripe webhook<br/>checks the signature"]
  end

  signin --> d1[("D1<br/>people, companies, roles")]
  gate --> d1
  gate --> durable["Durable Objects<br/>monthly calls of each company,<br/>rate limits of each person"]
  tx --> hyper["Hyperdrive, caching off"]
  hook --> hyper
  hyper --> neon[("Neon Postgres<br/>stock, suppliers, orders, plans<br/>row-level security")]
  signin -->|"make a checkout"| stripe["Stripe, test mode"]
  browser -->|"card, on Stripe's page only"| stripe
  stripe -->|"signed event"| hook
```

Staging and production are two copies of this. They share no database, secret or address.

### Setup for a new client

About an hour with the shop, most of it typing the register. You need the server's `/mcp` address and the supplier's phone numbers.

1. **The owner connects the app.** In Claude or ChatGPT, add a custom connector with the address. On the page that opens, choose "New here? Create an account" and type the **shop's name as the name**: the company is called "*name*'s company", and can't be renamed yet.
2. **Currency and time zone.** "Our currency is PKR and our time zone is Asia/Karachi." Without them, amounts have no currency.
3. **Suppliers.** One sentence for each: name, phone, the day they come, how many days a delivery takes.
4. **Products.** Up to 50 in one message, for example from a photo of a register page: name, size, unit, supplier, cost, pack size, and the number at which to buy more. Check the list before you say yes. Start with the 20 or 30 that sell fastest.
5. **The first count.** "I counted the shelf: ..." Until then a product shows 0.
6. **The helper.** The owner asks the app to invite the helper's email address as staff, and passes on the link. The helper creates an account with that address. **The operator** (us) then makes sure that the address is really theirs and confirms it: `npm run auth:verify-email:remote -- <address>`. The helper opens the link, accepts, connects the app, and chooses the shop, not their own company.
7. **Check it together.** "What are we running low on?" as the owner, and again as the helper. Both see the same figures, and only the owner can place an order.
8. **The plan.** Free is enough to try it. When the shop wants more, the owner chooses Pro at `/plans`.

Then agree on a day for the weekly count, before the main supplier comes.

### Known limits, and what to do instead

| Limit | What happens | Instead |
| --- | --- | --- |
| The app shows no screens | The same answer comes as text | Nothing to do: every job can be done in text |
| The app doesn't load skills | The weekly routine doesn't start by itself | "What should I count?", then "What is low?", then "Reorder it". Each answer names the next step |
| The app shows no forms | The question comes as text, and the model asks the person | Read the summary before you say yes. This is weaker: the model makes the second call itself |
| The app can't open Stripe's page | The person gets a link to `/plans` | Open it in a browser |
| The shop doesn't record every sale | Between two counts, a figure can be too high | Look at "last counted", and count before you order |
| No forecast | "Used most" is what left the stock | Set the reorder points from experience |
| No till, barcodes or receipts | It doesn't replace a cash register | Keep the till or the register |
| It contacts no supplier | Placing an order only records that the supplier agreed | Phone first, then place it |
| One stockroom for each company | No stock in two places | A second shop needs a second account |
| The server sends no email | A helper's address is confirmed by hand | The operator does it (step 6 above). It doesn't grow beyond a few shops |
| The month's calls are used up | Every tool stops, except seeing or changing the plan and removing a person | Choose a bigger plan, or wait for the 1st (UTC) |
| 120 calls a minute for a person, 20 of them changes | "Rate limit reached" | Wait the seconds it names |
| The database can't be reached | The call is refused and says so. A change may or may not be saved | Look first, then try again. Keep the paper register for a bad day |
| Payment is in Stripe's test mode | Nobody can really pay | Take the first payments by hand, and find a provider that serves Pakistan |
| A backup was never restored | We don't know how long it takes | Practise it before the first paying shop |

### Demo script, three minutes

Before: a test company with the `grocery` sample loaded **the same day**, connected as its manager, in a new chat. Have one backup: screenshots of the four screens.

| Time | Say | Type | They see |
| --- | --- | --- | --- |
| 0:00 | "A customer asks for ironing spray. You have none, and they take all their shopping to the next shop. That is the day this is for." | | |
| 0:20 | "You don't look for a menu. You ask." | What are we running low on? | The stock table: ironing spray 0, hand soap 19. Point at "last counted" |
| 0:50 | "It is only as good as the last count, so counting takes one sentence." | I counted the shelf: 16 hand soaps. | 19 becomes 16, with your name in the history |
| 1:15 | "Your supplier comes tomorrow." | Put everything that's low into an order for me to check. | The reorder form, with the supplier's phone number. Point at the warning: PO-1003 is a draft already |
| 1:45 | "You phone him, as always. He agrees." | Noor Distributors agreed. Place PO-1003. | It asks first, with the lines and PKR 9,480. Say yes. The order card says "placed" |
| 2:15 | "Your helper can count and receive goods, but can't order. And nobody sees another shop." | What do other shops pay for hand soap? | It can only see this shop |
| 2:35 | "And on Friday evening:" | How is the shop doing? | The dashboard |
| 2:50 | "Each of those customers is a sale that you keep. Shall we put your 20 fastest products in now?" | | |

If a screen doesn't open, read the text answer aloud: it has the same figures. If the model picks another tool, ask again with the product's name.

### The price

**Suggested: $5 a month for each shop (Pro, about PKR 1,400), with a free plan to try it, and $12 (Team, about PKR 3,300) for a busier one.** And once, for setting up a shop, about PKR 5,000, paid by hand outside the app. At $1 = PKR 276.

| Plan | A month | Tool calls a month | For |
| --- | --- | --- | --- |
| Free | $0 | 100 | Trying it, with a small weekly review |
| Pro | $5 | 1,000 | One shop, two people |
| Team | $12 | 5,000 | Several helpers, many suppliers |

These are in `src/billing/plans.ts`, and a change there changes the plans page, the chat and Stripe's setup.

**Why this price**

1. **What it is worth.** In the interview of 2 January (Muhammad played the shopkeeper), running out cost PKR 40,000 to 50,000 of sales a month, over 20 to 25 customers. If the shop keeps 10% of a sale (an assumption), that is PKR 4,000 to 5,000, and Pro is earned back when the app prevents about a third of it. This is the weakest part: no real shopkeeper has confirmed the figures.
2. **What others ask.** Software sellers in Pakistan name about PKR 2,000 to 6,000 a month for a cloud till system for one shop ([1](https://asaankhata.pk/pos-software-for-small-shops-in-pakistan/), [2](https://timelinedigi.com/blog/pos-software-price-in-pakistan)). Those are sellers' own pages, and some basic tills are free. This app has no till, so it has to cost less. Step 20's $29 would have been about PKR 8,000.
3. **What a shop uses.** Estimated, not measured: about 50 calls a month for weekly reviews with three suppliers, 210 for two people with four questions a day, and 50 for orders and deliveries. That is about 310, so Pro has room for three times as much.
4. **What is left.** Of $5, Stripe takes about $0.61 (2.9% and $0.30, 1.5% for a foreign card, 1% to change currency, 0.7% for subscriptions), so $4.39 is left. Of $12, $10.97.

**What it takes to break even**

| | Fixed cost a month | Pro shops needed |
| --- | --- | --- |
| Cloudflare's paid plan, so that a busy day can't reach a daily limit. Neon free | $5 | 2 |
| Neon paid too, awake 12 hours a day at its smallest size | About $14.50 | 4 |

This leaves out our own time, which is the real cost. Twenty shops on Pro bring about $73 a month after fixed costs, and half an hour of help for each shop is ten hours. So this price works only if shops mostly help themselves, and the set-up fee pays for the first visit.

**What would change it:** the shopkeeper's real loss, how much they keep of a sale, their answer to this price, the calls that a real shop uses in its first month, and a payment provider for Pakistan with other fees. The shop also needs Claude or ChatGPT. Claude's free plan allows [one custom connector](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp), which is enough to start.

Read on 1 January 2027: [Stripe's fees](https://stripe.com/pricing) and [its subscription fee](https://stripe.com/billing/pricing), [Cloudflare](https://developers.cloudflare.com/workers/platform/pricing/), [Neon](https://neon.com/docs/introduction/plans), and the [dollar rate](https://www.pakistantimes.com/currency-rates/usd-to-pkr/) of 30 December 2026.

## What I would sell first

My answer to [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/), in my own words:

I don't know about any other field except software development, so I will build workers in it, and I will sell them to companies that are providing services. Basically, my workers will do the end-to-end thing, not just like you need to give them a description and they will do everything and make. This is my idea, and honestly, I'm not sure right now at what price, but I think it would be around more than $100 per outcome, like of working as a software engineer for a month or something like that.

## Reflection

- What I learned: I learned about building, understanding a problem, and building a connector, and learned all the steps and everything that is necessary for solving that problem.
- What was hard, and how I got past it: Honestly, it was not that hard, but making a defense video and a demo video was a little uncomfortable for me because, in order to build that, you need to understand everything. It takes time. Otherwise, I have done previous steps that have given me the knowledge to build this.
- What I will learn next on my own: In the future, I will learn, and I will try to build different kinds of connectors and learn to solve problems from first-principles thinking.
