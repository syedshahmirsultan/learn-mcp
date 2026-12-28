import { bindings, defineConfig, exports, triggers } from "cf/config";
// Imported with the cf-worker attribute so TypeScript infers the Worker's
// exports (exports.default in the tests) from the real module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's deploy configuration for the Cloudflare CLI (cf 1.0). It
// was converted from Wrangler in step 09 (`cf migrate`). Build
// settings, such as the zod alias, live in vite.config.ts instead.
export default defineConfig({
	worker: {
		// One Worker per step, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-17",
		entrypoint,
		// Step 17 was created on 2026-12-28 (UTC), but the newest runtime cf
		// installs (workerd 2026-12-08) only supports dates up to 2026-12-08, so
		// we use the newest date it accepts. Dates from 2026-08-04 turn on Node.js
		// compatibility by default, so no nodejs_compat flag is needed.
		compatibilityDate: "2026-12-08",
		// Serve only the one production URL. Preview URLs would run uploaded,
		// untested versions against the same sign-in database and secret, on a
		// host that doesn't match BETTER_AUTH_URL.
		workersDev: true,
		previewUrls: false,
		observability: {
			// Workers Logs: every console line and one line per request. Traces: the
			// timed steps of a request (src/observe/spans.ts adds our own). 1 keeps
			// all of them; with much more traffic, lower the traces first. Where to
			// look for what: OBSERVABILITY.md.
			logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
			traces: { enabled: true, headSamplingRate: 1 },
			// Cloudflare logs each request's URL. During a sign-in that URL can hold
			// a one-time code or an invitation's ID, so the part after "?" is left out
			// of logs and traces.
			redactQueryString: true,
		},
		// The Durable Object classes this Worker owns. "sqlite" gives every object
		// its own SQLite database (the only kind the free plan allows). This entry
		// creates the class on deploy: removing or renaming it later needs a
		// "deleted" or "renamed" entry, because the stored data goes with it.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			// One object per company: its webhook subscriptions (src/state/company-events.ts).
			CompanyEvents: exports.durableObject({ storage: "sqlite" }),
				// The sales report Workflow (src/reports/workflow.ts). `name` is the
				// Workflow's identity on the account: its instances and their saved
				// steps belong to it. The step number keeps step 18, which copies this
				// config, from taking over this step's runs: change it when you copy.
				SalesReportWorkflow: exports.workflow({ name: "learn-mcp-step-17-sales-report" }),
		},
		// The CONSUMER side of the import queue: Cloudflare calls this Worker's
		// queue() handler with batches of messages. A queue has one consumer, so
		// the step number in the name keeps a later step, which copies this
		// config, from taking this step's messages: change it when you copy.
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-17-order-imports",
				// At most 5 messages per call. A message carries up to 50 CSV rows, so
				// one call handles at most 250 rows.
				maxBatchSize: 5,
				// Seconds to wait for a batch to fill, so a small import (1 message)
				// still starts within about 5 seconds.
				maxBatchTimeout: 5,
				// After the first try, try a failed message 3 more times.
				maxRetries: 3,
				// Seconds before a retry, unless the handler picks its own delay. Gives
				// a short Neon or D1 outage time to pass.
				retryDelay: 30,
				// At most 2 calls at once. Orders of one company are saved one
				// transaction at a time anyway, and more would only use up connections.
				maxConcurrency: 2,
				// Where a message goes when its retries run out, instead of being deleted.
				deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
			}),
			// The dead-letter queue needs a consumer too: without one, its messages
			// are deleted after a while and their import never finishes. This one
			// records their rows as failed (src/imports/consumer.ts).
			triggers.queue({
				name: "learn-mcp-step-17-order-imports-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				// A message that fails HERE has nowhere left to go, so keep trying: every
				// 10 minutes, up to 100 times (the most allowed), about 16 hours. That
				// outlasts most database outages and fits in the 24 hours a message is kept.
				maxRetries: 100,
				retryDelay: 600,
				maxConcurrency: 1,
			}),
			// The events queue: from the outbox to the subscribers' webhooks
			// (src/events/consumer.ts).
			triggers.queue({
				name: "learn-mcp-step-17-events",
				// The messages of a batch run side by side, each with its own database
				// connection and webhook request.
				maxBatchSize: 5,
				// An alert should be quick: wait 1 second for a batch to fill, not 5.
				maxBatchTimeout: 1,
				// Five tries in all. The handler picks the delays: 30 s, then 1, 2 and 4 minutes.
				maxRetries: 4,
				maxConcurrency: 5,
				deadLetterQueue: "learn-mcp-step-17-events-dlq",
			}),
			// Messages that broke on every try. A publish message starts again, a
			// delivery is given up on. Retried like the import dead letters above.
			triggers.queue({
				name: "learn-mcp-step-17-events-dlq",
				maxBatchSize: 5,
				maxBatchTimeout: 5,
				maxRetries: 100,
				retryDelay: 600,
				maxConcurrency: 1,
			}),
		],
		env: {
			// This Worker's public origin: Better Auth builds its issuer, discovery
			// documents and the MCP resource (BETTER_AUTH_URL + "/mcp") from it.
			// Steps 12 to 17 deploy to a second Cloudflare account, whose
			// workers.dev subdomain is syedshahmirsultan1.
			// .dev.vars overrides it with http://localhost:8787 for `npm run dev`.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-17.syedshahmirsultan1.workers.dev"),
			// A secret: .dev.vars locally, and in production set by you in your own
			// terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The HMAC key that seals confirmations (src/confirm), at least 32
			// bytes. Its own key, so changing it never signs anyone out. Set it with
			// `npx cf workers secrets update CONFIRMATION_SECRET`.
			CONFIRMATION_SECRET: bindings.secret(),
			// The sign-in database: D1 learn-mcp-step-17-auth. Better Auth keeps
			// users, sessions, companies (organizations), members and OAuth clients
			// and tokens here. Sales data lives in Neon (HYPERDRIVE). Its
			// migrations live in ./migrations; apply them with
			// `npx cf d1 migrations apply <database-id> --dir migrations --local`
			// (cf d1 is REMOTE unless you add --local, the opposite of Wrangler).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-17-auth",
				id: "4d67c88e-cb0a-4479-879d-294828040995",
			}),
			// Per-company settings cache (KV namespace learn-mcp-step-17-settings).
			// Neon holds the settings (table company_settings, row-level security);
			// KV keeps a copy under "org:<orgId>:settings", so a cached answer is
			// only ever one company's. update_company_settings deletes the key.
			SETTINGS_CACHE: bindings.kv({
				id: "77bad9ed948e45298a93550e47241327",
			}),
			// One UserState object per signed-in user per company (draft order, rate
			// limit). `worker` is this Worker itself, so change it with the name above
			// when you copy the step. Only src/state/index.ts uses this binding.
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "UserState",
			}),
			// One CompanyEvents object per company. Only src/state/index.ts uses it.
			COMPANY_EVENTS: bindings.durableObject({
				worker: "learn-mcp-step-17",
				exportName: "CompanyEvents",
			}),
			// The producer side of the events queue. A message only says "look in this
			// company's outbox" or "send this event to that subscription".
			EVENT_DELIVERIES: bindings.queue({
				name: "learn-mcp-step-17-events",
			}),
			// The PRODUCER side of the import queue: bulk_import_orders sends batches
			// of CSV rows here with env.ORDER_IMPORTS.sendBatch(). The same Worker
			// consumes them (triggers, above).
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-17-order-imports",
			}),
			// The sales report Workflow, declared in exports above. The tools start
			// runs with env.SALES_REPORT.create() and look them up with get(). Like
			// USER_STATE, `worker` is this Worker itself: change both names when you
			// copy the step. The tests need this binding too: they can only watch a
			// Workflow run (introspectWorkflowInstance) through a binding.
			SALES_REPORT: bindings.workflow({
				name: "learn-mcp-step-17-sales-report",
				worker: "learn-mcp-step-17",
				exportName: "SalesReportWorkflow",
			}),
			// Workers AI, for embeddings (@cf/baai/bge-m3, 1,024 numbers). AI has no
			// local version, so even `npm run dev` calls Cloudflare. `npm test`
			// never does: vitest.config.ts sets remoteBindings: false and
			// EMBEDDINGS=test, the offline test embedder.
			AI: bindings.ai({
				dev: {
					remote: true,
				},
			}),
			// The business database: Hyperdrive config learn-mcp-step-17, in front of
			// the step-17 Neon branch's DIRECT (non -pooler) endpoint, as the
			// connector role stockroom_app. Hyperdrive holds the password and pools
			// the connections. Query caching is OFF: the cache can't see which
			// company a transaction set, so it could hand one company another's
			// rows (book lesson 19.9). Locally, `npm run dev` connects straight to
			// step-17-dev using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the git-ignored .env file.
			HYPERDRIVE: bindings.hyperdrive({
				id: "6abde81d4ce44b33bea2d6368c5e7894",
			}),
			// No HYPERDRIVE_ENTERPRISE_1 here yet, as in steps 11 to 16: the free plan
			// allows 10 Hyperdrive configs per account, and the first account's are
			// all used by the earlier steps while they are graded. Step 17, like steps 12 to 16, is on a
			// separate account, so there is room again if you want it. Without it, the deployed Worker can't serve a
			// company on a dedicated database: the tenant router refuses it (503)
			// and never falls back to the shared tables. The tests bind a dedicated
			// database themselves (vitest.config.ts). To serve one live, create
			// learn-mcp-step-17-enterprise-1 and add the binding back, as in step 10.
		},
	},
});
