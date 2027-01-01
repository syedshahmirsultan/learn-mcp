Live server: https://learn-mcp-step-20.syedshahmirsultan1.workers.dev/mcp

# Step 20 notes: billing and distribution

## What the step added, in facts

- Three plans for each company, with limits that start again on the first day of the month (UTC):

  | Plan | Price a month | Tool calls | Report years | Imported rows |
  | --- | --- | --- | --- | --- |
  | Free | $0 | 100 | 1 | 100 |
  | Pro | $29 | 2,000 | 10 | 5,000 |
  | Team | $99 | 10,000 | 50 | 25,000 |

- Payment on Stripe's own page, in test mode. The server makes each Checkout session for the signed-in company, only for an admin, and saves the session ID with that company in Neon.
- A webhook at `/api/stripe/webhook` that checks Stripe's signature, finds the company from the saved session, and only then changes the plan.
- A usage counter in a Durable Object for each company (`org:<orgId>:usage`), checked before every counted tool call.
- `get_my_plan` with a small widget, `upgrade_plan`, and a `/plans` page.
- `DISTRIBUTION.md`: the checklist and materials for the Claude and ChatGPT directories. Nothing was submitted.
- Run it: `npm run dev`. Test it: `npm test`. Deploy it: `npm run deploy`.

## The decisions, and where they are written

The full list is in `plan.md`. The main ones:

- **If the plan or the count can't be read, the call is refused**, so a fault never gives free use.
- **The webhook asks Stripe for the subscription as it is now** and doesn't trust the time on the event. Stripe's times are exact only to the second, so two events can have the same one.
- **An action that uses 10% or more of a month's limit asks first.** On Free and Pro that includes every one-year report.
- **Some tools never use up a call**: seeing the plan, upgrading, checking a report or an import, and removing a member.
- **When a company drops to a smaller plan, queued work stops** at its next check. Orders already saved stay.
- **For a ChatGPT listing**, the plan is a separate address that keeps the limits and has no upgrade link, because OpenAI doesn't allow one. It is planned in `DISTRIBUTION.md`, not built.

## How it was tested

**Billing attacks** (`test/billing-attacks.test.ts`), 8 of 8 pass:

| Attack | Result |
| --- | --- |
| A member who isn't an admin tries to upgrade | Refused, in the chat and on the plans page |
| A webhook for company A's session names company B | Only A's plan changes |
| The same event arrives twice | The plan changes once |
| An older event arrives after a newer one | The newer plan stays |
| Twenty tool calls at once, near the limit | They can't pass the limit |
| A cancellation while a report or an import is in progress (3 tests) | The work stops |

Each protection was then broken on purpose in a throwaway copy, and all 8 tests failed, as they should.

**The whole suite** ran once with the plan limits in: 861 tests passed and 21 were skipped, and 6 files had failures. Three tests didn't know the new tools and widget yet, two log lines broke our own logging rule, and two files failed probably because of a slow connection. After the corrections, those files were run again and passed.

**In the apps, on 1 January 2027,** with a new company on Free in each:

| Step | Claude | ChatGPT |
| --- | --- | --- |
| Plan shown as Free | Yes (`claude.png`) | Yes (`chatgpt.png`) |
| The first report uses the whole month, and the second is refused | Yes (`claude1.png`) | Yes (`chatgpt1.png`) |
| Test payment, and the plans page shows Pro | Yes (`claude2.png`, `claude3.png`) | Yes (`chatgpt2.png`) |
| `get_my_plan` shows Pro after the payment | Yes (`claude4.png`) | Yes (`chatgpt3.png`) |
| The refused report can be built on Pro | Yes | Not tried |

In Claude, the upgrade opened a request to visit Stripe's page (URL-mode elicitation).

**Not tested live:** a cancelled subscription, a failed payment and the Team plan.

## Tenant isolation

- Plans, Checkout sessions and usage all belong to one company. No tool takes a company as input.
- The two live companies show it: after Claude's company used its report and paid for Pro, ChatGPT's company was still on Free with 0 report years used.
- `stripe_events` can't be read by the server's normal database role at all.

## Reflection

- What I learned:I learned about adding a payment mechanism and plan limits, imposing them, and the best practices of having your core business logic in your server rather than AI apps 
- What was hard, and how I got past it: Honestly, nothing was hard because I know, after reading that, that I need to have this mechanism. At the end of the day, our goal is to make connectors that people can subscribe to, so we can get benefit from that. 
- What I will learn next on my own: I will learn to implement this payment thing and logic on different kinds and different types of connectors, which I will build in the future. 
