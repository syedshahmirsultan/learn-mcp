# Billing plan: three plans, one check, payment on Stripe (step 20)

Status: **approved by the owner on 1 January 2027**, with all five decisions in section 8.

The rules come from book lessons 17.9 and 20.15: the server checks who has paid on every call, a screen gets the same check as the model, payment happens outside the chat, and a company that hits a limit gets a normal tool error with one link that fixes it.

## 1. The plans

Priced per company, in US dollars, with no limit on members.

| | Free | Pro | Team |
| --- | --- | --- | --- |
| Price a month | $0 | $29 | $99 |
| Tool calls a month | 100 | 2,000 | 10,000 |
| Report years a month (a 3-year report uses 3) | 1 | 10 | 50 |
| Imported rows a month (one file holds up to 500) | 100 | 5,000 | 25,000 |

A company with no plan record is on Free. The limits that exist today stay on every plan: 120 calls, 20 changes and 20 searches a minute per user.

## 2. Do the prices cover the costs?

List prices read on 1 January 2027: [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Neon](https://neon.com/docs/introduction/plans), [Stripe](https://stripe.com/pricing) (US cards).

**Today the bill is $0**, because everything runs on free plans. The sums below are for selling it, on Workers Paid and Neon Launch.

**What costs money is time awake, not calls.** Neon sleeps after 5 minutes without work. So one lonely call keeps the database awake for 5 minutes:

- 0.25 CU x 5/60 hour x $0.106 = **$0.0022**, the worst case for one call.
- The database is fixed at 0.25 CU. Awake all month (730 hours) it costs **$19.35**, and it can't cost more, however many calls or companies there are.
- Cloudflare costs $5 a month. Our requests, queue messages and Workflow steps fit far inside what that includes, and embedding a search costs about a hundredth of a cent at most.

| A company that uses every call, each one alone | Free | Pro | Team |
| --- | --- | --- | --- |
| Neon, worst case | $0.22 | $4.42 | $19.35 |
| Stripe (2.9% + $0.30, and 0.7% for Billing) | $0 | $1.34 | $3.86 |
| Left from the price | -$0.22 | $23.24 | $75.79 |

**The fixed bill:** $5 + $19.35 = $24.35 a month at most, plus $0.35 for each GB stored. One Pro customer brings in $27.66 after Stripe's fees, so one customer covers it.

**Not included:** your own time, support, tax, and a bigger database. If the database ever needs more than 0.25 CU, do these sums again. A dedicated database stays a separate contract.

## 3. The check on every tool call

```text
token -> still a member? -> per-minute limit -> scope and input -> PLAN AND USAGE -> the tool
```

1. **Read the plan.** Each request already reads the company's row in `tenants` from Neon. The same query will read its plan too, so this adds no round trip. Nothing is cached, so a payment counts from the next call.
2. **Count the call.** One wrapper around `registerTool`, set up before the first tool as the log and the audit are, asks the company's usage counter to take one call. No tool can be forgotten, and a test will go through the whole tool list.
3. **Run the tool, or refuse.** A refusal is a tool error, not an HTTP error, so the model can read it and pass it on.

A widget's calls take the same path, so a widget needs no check of its own. If the plan or the counter can't be read, the call is refused.

**The message at the limit:**

> Your company has used all 100 tool calls of its Free plan for January. Nothing was done. The limit resets on 1 February (UTC). An admin can choose a bigger plan at https://learn-mcp-step-20.../plans

**What counts:**

- Every call that reaches a tool counts once, even if the tool then fails. An action confirmed in a second call counts twice.
- These never use up a call: `get_my_plan`, the upgrade tool, `get_report_status`, `get_import_status` and `remove_member`. The report widget checks its status up to 120 times, which alone would empty a Free plan. And a company over its limit must still be able to remove someone.
- Report years and rows are taken when the work is accepted, under the report's or import's own ID, so a retry never takes them twice.
- `tasks/get` and `events/poll` are not tool calls. They keep the per-minute limit only.

**Work that runs later:** an import or report remembers the plan it started on. Before each batch of rows and each report step, next to today's membership check, the server reads the plan again. If the company is now on a lower plan, the work stops with a clear reason. Orders already saved stay.

## 4. Where usage is counted

- A new Durable Object class, `CompanyUsage`, with one object per company named `org:<orgId>:usage`. The name comes from the verified sign-in, never from input.
- It compares and adds in one step, one call at a time. So twenty calls at once can't pass the limit.
- It holds the month and three numbers. The month is the calendar month in UTC, and a new month starts from zero by itself.
- An upgrade raises the limit at once and keeps the usage so far.
- The plan is in Neon and the count is in the Durable Object. Neither is ever in the Worker's memory.

## 5. Payment, outside the chat

1. An admin asks to upgrade. The server checks the role, creates a Stripe Checkout session, and saves the session ID with the company in Neon.
2. The app gets a link to Stripe's page (URL-mode elicitation, or a plain link where the app can't do that). The limit message links to a signed-in `/plans` page on this Worker, which does the same for an admin. No card details reach the chat, a widget or this server.
3. Stripe calls `/api/stripe/webhook`. The server checks the signature, finds the company from the saved session, and only then changes the plan. The "thank you" page changes nothing.
4. Cancelling happens on Stripe's own customer page, linked from `/plans`.

**New tables** (migration 0022, in the shared database, with forced row-level security): `company_plans`, `checkout_sessions` and `stripe_events`. A webhook has no signed-in user, so one narrow database function returns only the company for a session or subscription ID. Everything after that runs as that company.

**Events out of order.** The step asks us to ignore an event older than the change already applied. [Stripe's docs](https://docs.stripe.com/webhooks) say not to use an event's `created` time for that, because it is only exact to the second. So each event is only a signal: the server stores its ID, locks the company's plan, asks Stripe for the subscription as it is now, and saves that. A late event then can't undo a newer one.

| Stripe says | The company gets |
| --- | --- |
| Active, or cancelled but paid until the end of the month | Its paid plan |
| Payment failed, Stripe is still trying again | Its paid plan |
| Ended or unpaid | Free, from the next call |

## 6. Limits of this plan

- **ChatGPT directory.** [OpenAI's rules](https://developers.openai.com/plugins/plugin-guidelines#commerce-and-monetization) forbid showing plans, promoting upgrades or linking to checkout in a listed plugin. A setting will keep the limits and drop the link (instruction 6).
- **A refused call still wakes the database**, because membership and plan are read first. The $19.35 ceiling covers it.
- **Real sales** need a Stripe account in a country Stripe supports. This step uses test mode only.

## 7. Decided while building

- **"A large share" is 10% of the month's limit or more.** So a one-year report asks first on Free (100%) and Pro (10%), and not on Team (2%). An import always asks, and now also says how much it uses.
- **Given back:** report years are returned when a report never started, or when the user said no to its size. Not when it was cancelled half-way, because the orders were read by then.
- **`upgrade_plan` and the link.** An app that can open links gets Stripe's Checkout page. Any other app gets the link to `/plans`.
- **Calls over the plan's limit** are in the Worker's logs, not in the audit table, so a flood of them can't fill the database.

## 8. Decisions for the owner

1. The prices and limits in section 1.
2. Calendar months in UTC for everyone, not each company's own billing date.
3. A company keeps its plan while Stripe retries a failed payment.
4. Work in progress stops when the plan drops.
5. Two lines in `ARCHITECTURE.md`, in a commit of their own before the code: one file may read the two Stripe secrets (rule 3), and `src/db/tenant.ts` also holds the webhook's company lookup (rule 1).
