# Where to look when something breaks

Four places, from quickest to deepest. All of them are for production, `learn-mcp-step-20`. For staging, use `learn-mcp-step-20-staging`: it has its own logs and traces.

| Place | Answers | How to open it |
| --- | --- | --- |
| **Logs** | Which tool calls failed, for whom, how often, how slow | Cloudflare dashboard: **Workers & Pages**, the Worker, **Observability** |
| **Traces** | Where the time went inside one call | The same page, the traces view |
| **Metrics** | Is the whole Worker up? Requests, errors, CPU time | The Worker's **Metrics** tab. Queues and Workflows have their own pages |
| **Audit log** | Who did what, for good | The `audit_log` table in Neon (SECURITY.md) |

Live, in a terminal: `npx cf observability tail --worker learn-mcp-step-20`. Stored logs and traces can also be searched with `npx cf o11y telemetry query`.

## Start from what you see

| What the user says | Look here first | Then |
| --- | --- | --- |
| "The tool says the service is unavailable" | Logs: `event = tool_call` and `result = error`. Read `error_type` | Copy the `request_id` and search for it: the line `<tool> failed` has the details, and the trace shows the step that broke |
| "It said no, but it should have worked" | Logs: `result` is `tool_error`, `forbidden` or `rate_limited` | The server works. `invalid_input` often means that a tool's description needs clearer words |
| "It is slow" | Traces: open the slow call's `tools/call` span | Long `db connect`: Hyperdrive or Neon is waking up. Long `db transaction`: a slow query, or many small ones. Many `tools/call` spans: the model calls the tool in a loop. Time in none of our spans: a search waiting for Workers AI |
| "My import never finished" | `get_import_status`, then logs with its `request_id` | Spans `queue send` and `queue process order-imports`. `order-imports-dlq` means that every try failed |
| "My report is stuck" | `get_report_status` names the step | Cloudflare dashboard: **Workflows**, the run whose ID is the report's ID. Spans: `workflow step ...` |
| "I got no event" | Logs: `webhook failed` or `event subscriptions ended` | Spans `queue process events`. The event itself is in the `event_outbox` table |
| "I can't connect or sign in" | Logs: the request's own line, with status 401 or 403 | There is no `tool_call` line, because no tool was reached. 401: sign in again. 403: no longer a member, or a permission is missing |
| "Who changed this?" | The audit log | A `started` row with nothing after it: the call was cut off, so check the data |

## The log line

Every tool call writes one line (`src/observe/tool-calls.ts`):

```json
{"event":"tool_call","tool":"list_orders","user_id":"...","org_id":"...","request_id":"...","client_id":"...","duration_ms":143,"result":"ok","error_type":null}
```

| `result` | Meaning | `error_type` |
| --- | --- | --- |
| `ok` | Done | none |
| `asked` | Nothing happened yet, the user was asked to confirm | none |
| `forbidden` | Not allowed | `role` or `missing_scope` |
| `rate_limited` | Too many calls in a minute, or the company has used up its plan for the month | `rate_limit`, `plan_limit` |
| `tool_error` | The tool works and said no | `invalid_input`, `refused`, `unknown_tool` |
| `error` | **The server failed. Look into it** | `postgres_` and its code, `timeout`, `ECONNREFUSED`, `TypeError`, `invalid_output` ... |

Watch the share of `error`. A high share of `tool_error` is a sign about the tool's words, not about the server.

A call without a valid sign-in has no line, because there is no user yet.

## The spans

| Span | Around |
| --- | --- |
| `tools/call <tool>` | The whole call, with its result and error type |
| `db connect`, `db transaction`, `db find company database` | Postgres: opening the connection, the queries, and looking up where a company's data lives |
| `queue send <queue>`, `queue process <queue>` | Putting messages on a queue, and handling one message |
| `workflow create`, `status`, `terminate`, `send event` | What the server asks of a report's run |
| `workflow step <name>` | One step of a report that uses the database, with the number of the try |

Cloudflare adds its own spans for the request, D1, KV, Durable Objects, queues and outgoing calls.

**One job, several traces.** A queue message or a Workflow run starts later, so it has a trace of its own. The label `app.request_id` is the same in all of them, and it is `request_id` or `requestId` in the logs. Search for it to follow one import or report from the user's call to the end.

## What is never written down

No arguments, answers, names, emails, order details, tokens or passwords. An error keeps its type, and for Postgres the code and the names of the table, column and constraint. IDs are kept, because without them nobody could be helped. `test/tool-call-log.test.ts` and `test/secrets.test.ts` check this.

Never add `console.log(args)` or `span.recordException(err)`: an error's message can quote a customer's row.

## Good to know

- Logs and traces are kept for 7 days. The free plan takes 0.5 GB a day for the whole account, then nothing more until 00:00 UTC. The audit log stays.
- We keep every call (`headSamplingRate: 1`). With much more traffic, lower the rate for traces first, in `cloudflare.config.ts`.
- A Worker's clock only moves while it waits for something. A span or a call of 0 ms did no waiting. It isn't broken.
- Cloudflare's traces are in beta, so the names of its own spans may change.
- Cloudflare's own span for an outgoing webhook holds the address it was sent to. The part after `?` is removed (`redactQueryString`), but the path stays. A subscriber should not put a secret in the path.
