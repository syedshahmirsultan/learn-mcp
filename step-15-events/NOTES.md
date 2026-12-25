# Step 15 notes: Events

Live server: https://learn-mcp-step-15.syedshahmirsultan1.workers.dev/mcp


Defence video: _link to be added_

## What I built and how to run it

The server now tells clients when something happens, with the MCP Events extension (`io.modelcontextprotocol/events`). There are two events:

- **`order.created`**: someone recorded an order with `create_order` or `submit_draft`. Bulk imports don't send it, because one file could send 500 alerts.
- **`sales.threshold_reached`**: an order took a month's sales to the company's monthly target, or past it. An admin sets the target with `update_company_settings` (`monthlyTarget`). Imported orders count towards it. A month that is already past the target when the target is set sends nothing.

A client gets them by polling (`events/poll`) or by webhook (`events/subscribe`). An app that supports neither, such as Claude today, can call the tool `list_recent_events`.

Run it from this folder:

- `npm install`, then `npm run dev` for the local server
- `npm run typecheck` and `npm test` for the checks
- `npm run deploy` to deploy

## My decisions

| Decision | Why | What was turned down |
| --- | --- | --- |
| Subscriptions live in one Durable Object per company | Both events belong to the company, so there is one place to look for subscribers | Each user's `UserState`, which the step's README describes |
| The monthly target is a new setting, `monthlyTarget` | The existing `salesThreshold` already means "a large order" | Using `salesThreshold` for both |
| Bulk imports send no `order.created`, but they count towards the target | One file could send 500 alerts | One event for every imported order |
| Polling and webhooks, no push | Neither needs a connection that stays open | Push (`events/stream`) |
| Events carry no customer name | Someone could type an instruction into a name, and an AI might read it with nobody watching. `list_orders` gives the name when it is needed | The customer name in `order.created`, which the step's README lists |
| Every event is saved in the same transaction as its order (the outbox) | An order that rolls back never sends an event, and a saved one never loses it | Sending straight from `create_order` |
| My server checks every webhook URL itself | I don't want to depend on the platform to block private addresses | Trusting Cloudflare's block alone |

How they were made: the outbox, the envelope on every event and the URL check were requirements I gave Claude. Claude proposed the first four, with reasons, and I agreed. Claude chose to leave out the customer name when it defined the events.

### My tenant isolation decision

One company's events can never reach another company, because the company decides which Durable Object is opened.

- **Where the company comes from:** the verified sign-in token. `src/tenant/resolve.ts` reads it on every request and checks that the user is still a member. No tool or event method takes a company ID.
- **What keeps others out:** the object's name is `org:<orgId>:events` (`src/state/index.ts`), so another company's subscriptions are not in it. The saved events are in `event_outbox`, which has row-level security.
- **In the background:** the queue message carries the company, user and request of the call that caused the event. Right before sending, the consumer checks that the subscriber is still a member of that company.
- **The tests that prove it:** `test/tenancy/events.test.ts` (two companies, all three ways to read events) and "goes to every matching subscription of the company, and to no other company" in `test/event-delivery.test.ts`.

## What changed from step 14

**New files**

| File | What it does |
| --- | --- |
| `db/migrations/0019_event_outbox.sql` | The `event_outbox` table and the `monthly_target` setting |
| `src/events/definitions.ts` | The two events: names, payloads and filters |
| `src/events/sales-events.ts` | Decides when each event happens |
| `src/events/outbox.ts` | Saves events and reads them back |
| `src/events/queue.ts` | Tells the queue to publish after the order is saved |
| `src/events/consumer.ts` | Takes messages from the queue and sends the webhooks |
| `src/events/webhook.ts` | Signs and sends one webhook |
| `src/events/callback-url.ts` | Checks a webhook's URL |
| `src/events/index.ts` | Answers `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe` |
| `src/state/company-events.ts` | The company's Durable Object: subscriptions and deliveries |
| `src/tools/list-recent-events.ts` | The fallback tool |
| `src/skills/sales-event-follow-up/SKILL.md` | Tells the model what to do when an event arrives |

**Changed files**

| File | What changed |
| --- | --- |
| `src/sales/create-order.ts` | Saves the events in the same transaction as the order |
| `src/tools/create-order.ts`, `src/tools/submit-draft.ts` | Publish after the order is saved |
| `src/imports/store.ts`, `src/imports/consumer.ts` | Imported orders count towards the target |
| `src/company/settings.ts` and the two settings tools | The new `monthlyTarget` |
| `src/sales/orders.ts`, `src/tools/list-orders.ts` | `list_orders` can look up one order by its number |
| `src/state/index.ts` | Opens the company's Durable Object |
| `src/server.ts`, `src/index.ts`, `src/skills/index.ts`, `cloudflare.config.ts` | Connect the new parts: the event methods, the tool, the skill, the two queues and the Durable Object |

The reports, tasks, widgets and sign-in work as they did in step 14.

## How an event travels

1. The transaction that saves the order also writes the event to the `event_outbox` table (migration 0019).
2. After the commit, the tool puts a small "publish" message on the queue `learn-mcp-step-15-events` and answers the user. It never waits for a webhook.
3. The queue consumer reads the new events from the outbox, asks the company's Durable Object who wants them, and queues one "deliver" message per subscription.
4. Each "deliver" message sends one signed webhook. It is tried five times in about 8 minutes, then given up on. The event stays in the outbox, and the client can still read it with its cursor.

What can go wrong, and what happens then:

| Problem | Result |
| --- | --- |
| The order rolls back | Its event rolls back with it, so nothing is sent |
| The queue refuses the message, or the Worker stops right after the commit | The event is in the outbox. An alarm, set before the transaction, sends the message about a minute later |
| The database is down for a long time | The message goes to the dead-letter queue, which sets the alarm again |
| A message arrives twice | The Durable Object knows which deliveries are finished and skips them |
| A webhook got the event but its answer was lost | It gets the event again with the same `webhook-id` and `eventId`, and can drop the repeat |
| A webhook is slow or broken | It is cut off after 5 seconds. Other webhooks have their own messages |

One gap is left. If the alarm can't be set and the queue refuses the message too, the event waits in the outbox until the company's next order or subscription.

## Where the state lives

### Subscriptions: one Durable Object per company

The choice was between each user's `UserState` object from step 11 and one new object per company.

| | In each user's `UserState` | One `CompanyEvents` object per company (chosen) |
| --- | --- | --- |
| Finding who wants an event | Every member must be found first, then every member's object asked, for each event | One call to one object |
| Keeping users apart | Free: a user's object holds only their own data | The code must do it: each row has a user ID, and subscribing and unsubscribing always use the caller's |
| Load | Spread over many objects | All of a company's subscriptions share one object, which handles one call at a time |
| A user leaves the company | Their object has to be found and cleaned | Their rows are deleted in one place |
| Code | No new class | A new class, with its own alarm |

I chose one object per company because both events belong to the company. `sales.threshold_reached` has to reach every subscriber, and with `UserState` a member who is missed gets no alert and nobody notices. The price is that keeping users apart is now the code's job inside that object, so the tests check it. It also makes the object a possible bottleneck. It does no slow work itself (it never calls Neon or a webhook), and a user can have at most 20 subscriptions.

The object is named `org:<orgId>:events`. The company ID comes from the verified token, or from the tenant envelope on a queue message, never from what a client sends.

It stores the webhooks' signing secrets, because it needs them to sign. They are deleted when the subscription ends, which is after 24 hours at most unless the client refreshes it.

### Threshold state: in Neon, not in a Durable Object

"Has this month's target been reached?" is answered by the outbox itself. The event's key is the month and the target (for example `2026-12:500000`), and the table allows each key once per company.

- **Why:** the check, the order and the event are in one transaction. If the order rolls back, the target is not marked as reached.
- **Why not a Durable Object:** it can't take part in a Neon transaction. If one of the two saved and the other failed, an alert would be lost or sent for nothing.
- **The price:** each order adds up its month's sales, one more query for each order while the company has a target.

Which events each subscription has already seen is kept in the Durable Object, beside the subscription. Losing it would mean a repeat or a replay, never a wrong sale.

## From an event to a report or a widget

An event only holds facts, such as "December 2025 reached its target of 100,000". It never tells the model what to do. Three things together lead the model to the right tool:

1. **What the user asked for** when they subscribed, for example "and then start the yearly report". This decides *whether* something happens.
2. **The event's description** in `events/list`, and the `sales-event-follow-up` skill. They say *which tool* fits which event.
3. **The fields in the event**, which are exactly what the tools need: the month for the chart, the year for the report, the order number for the table.

| Event | Tool the model calls | What the user sees |
| --- | --- | --- |
| `order.created` | `list_orders` with `order_no` | The order in the orders table widget |
| `sales.threshold_reached` | `get_sales_summary` for the `month`, by product | The sales chart widget |
| `sales.threshold_reached`, if the user asked for a report | `generate_sales_report` for the year | A task, then the finished report |

The instructions are kept out of the event on purpose. An AI may act on an event while nobody is watching, so if an event could give orders, anyone able to change an event's text could give them too. The tools also check the sign-in, company and role again, as for any other call.

### Example flow

The user, in an app that supports events:

> Tell me when we reach this month's sales target. Show me what sold, and start the yearly report.

1. The app subscribes to `sales.threshold_reached`.
2. Later, a colleague records an order that takes December past the target. The app receives:

   ```json
   {
     "eventId": "6f1c2a34-…",
     "name": "sales.threshold_reached",
     "timestamp": "2025-12-31T09:15:00.000Z",
     "data": { "month": "2025-12", "threshold": 100000, "total": 101250, "currency": "PKR", "order_no": "SO-1120" }
   }
   ```

3. The model calls `get_sales_summary` with `{ "groupBy": "product", "from": "2025-12-01", "to": "2025-12-31", "limit": 10 }`. The user sees the chart.
4. The user asked for the report, so the model calls `generate_sales_report` with `{ "year": 2025 }`. The server answers with a task straight away and builds the report in the background (step 14).
5. The model writes: "December reached its target of PKR 100,000 and is now at PKR 101,250. I've started the 2025 report."
6. The task finishes and the app gets the report. An admin still has to approve it. An event never does that.

If the same event arrives twice, the model skips the `eventId` it already handled. If it doesn't, `generate_sales_report` returns the report that is already being built.

`test/event-flow.test.ts` runs both flows against the real server, with the test in the model's place. It proves that each event holds what the next call needs. It can't prove what a real model chooses, so that has to be tried in a real app.

## Keeping companies apart

- Every event and every queue message carries the tenant envelope (`orgId`, `userId`, `requestId`) of the call that caused it.
- `event_outbox` has row-level security, and every query filters by company as well.
- The consumer opens only the Durable Object of the company in the envelope, so another company's subscriptions are not there to be found.
- Right before each webhook, the server checks that the subscriber is still a member. If not, all their subscriptions end and the webhook gets a `terminated` notice.

## Which URLs a webhook may use

The client chooses the URL, so the server checks it (`src/events/callback-url.ts`):

- It must be `https`, with a host name. IP addresses, `localhost` and names like `printer.local` are refused.
- Before every request, the server looks the name up, and every address behind it must be public. Checking only when subscribing is not enough, because a name can be pointed somewhere else later.
- Redirects are never followed.
- Before the first event, the endpoint must send back a random challenge, so nobody can subscribe someone else's website.

**What this doesn't cover:** `fetch` in a Worker looks the name up again by itself, and I can't tell it to use the address I checked. A name that changes in the moment between the two lookups would pass. Cloudflare also blocks private addresses, so that is the second guard, but it is their rule and not mine.

## Client support for Events

Checked in the documentation on 2026-12-24:

| Client | Polling | Webhook |
| --- | --- | --- |
| Claude on the web and Claude Desktop | No | No |
| Claude Code (terminal, experimental) | Yes | No |
| ChatGPT | No | Yes |
| MCP Inspector | Yes | Yes |

**What I saw on 2026-12-24, with the fallback tool:**

- **Claude on the web** (`claude.png`, `claude1.png`): I recorded an order and asked for the recent events, and Claude listed `order.created` for SO-1120. Then I set the monthly target to 1 and recorded SO-1121 for February 2024. Claude said that the order triggered the monthly target event.
- **ChatGPT** (`chatgpt.png`): I recorded SO-1122, also for February 2024.
- **Sent only once:** after these three orders, the outbox on the live database holds three `order.created` events and one `sales.threshold_reached`, for SO-1121. SO-1122 didn't send a second one.
- **A real webhook to ChatGPT:** _not tested yet._

**To check with ChatGPT:** its guide says `webhook-id` should be the same as `eventId`. The MCP specification says it must not be. I followed the specification.

## The fallback: `list_recent_events`

It is an ordinary tool that reads the same outbox, so it works in every app. An event has the same `eventId` here as in a webhook. The difference is that nothing arrives by itself: the user has to ask. The answer includes a cursor, and passing it back as `after` returns only what is new since then.

## Trigger each event and see it arrive

Connect `https://learn-mcp-step-15.syedshahmirsultan1.workers.dev/mcp`, sign in as an admin of the company, and make sure the company has the demo sales.

**In Claude, with the fallback tool:**

1. **`order.created`**: "Record an order for ayesha@khanstationers.pk: 1 Stapler Heavy Duty, dated 10 January 2024. Then list the recent events." The answer shows `order.created` with the new order number.
2. **`sales.threshold_reached`**: "Set our monthly sales target to 1. Then record an order for ayesha@khanstationers.pk: 1 Stapler Heavy Duty, dated 10 February 2024. Then list the recent events." The answer shows both events, the second one for `2024-02`.
3. **Only once**: record another order dated 11 February 2024 and list the events again. There is a new `order.created`, and still one `sales.threshold_reached` for `2024-02`.
4. **Clean up**: "Remove our monthly sales target."

A company must have its currency, first month of the financial year and large order amount set before it can have a target. If they are missing, the tool asks for them. The dates are in 2024 because the demo sales are all in 2025, so those months start empty. The orders are real rows and stay in the company.

**In ChatGPT, with a real webhook** (needs an account and chat that support MCP events):

1. "Subscribe to new orders from Stockroom, and show me each one when it arrives."
2. Record an order from Claude, as above.
3. The event should appear in the ChatGPT chat by itself within a minute or so.

**In the MCP Inspector:** connect to the same address and poll `order.created`. The first poll returns no events, only a cursor. Record an order, then poll again with that cursor.

If a webhook doesn't arrive, look at the Worker's logs in the Cloudflare dashboard. A failed send is logged there, and it is tried again for about 8 minutes.

## Tests for the two promises

- **One company never receives another company's events:** `test/tenancy/events.test.ts` gives two companies their own orders and checks polling, `list_recent_events` and webhooks in both directions. `test/event-delivery.test.ts` also sends queue messages that carry the wrong company.
- **A duplicate delivery is ignored:** `test/event-delivery.test.ts` repeats queue messages and gets one webhook. It also loses a receiver's answer, so the webhook is sent twice, and checks that both copies have the same IDs and that the receiver can drop the second one.

## Practice

Practice: _to be added_

## Reflection

I learned about the Model Context Protocol's event extension and learned how events work and why using events is necessary for building something for a production-grade system, because it's a set of events that got triggered. The hard part, the little thing that made me a little uncomfortable, was understanding these subscribers and events. All the combined things working together was a little hard, and I understood using Claude and ChatGPT. In the future, events are a good thing. I will try my best to use them for building production-grade connectors.
