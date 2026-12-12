import { bindings, defineConfig, exports } from "cf/config";
// Imported with the cf-worker attribute so TypeScript infers the Worker's
// exports (exports.default in the tests) from the real module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's deploy configuration for the Cloudflare CLI (cf 1.0). It
// was converted from Wrangler in step 09 (`cf migrate`). Build
// settings, such as the zod alias, live in vite.config.ts instead.
export default defineConfig({
	worker: {
		// One Worker per step, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-11",
		entrypoint,
		// Step 11 was created on 2026-12-11 (UTC), but the newest runtime cf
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
			enabled: true,
		},
		// The Durable Object classes this Worker owns. "sqlite" gives every object
		// its own SQLite database (the only kind the free plan allows). This entry
		// creates the class on deploy: removing or renaming it later needs a
		// "deleted" or "renamed" entry, because the stored data goes with it.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// This Worker's public origin: Better Auth builds its issuer, discovery
			// documents and the MCP resource (BETTER_AUTH_URL + "/mcp") from it.
			// .dev.vars overrides it with http://localhost:8787 for `npm run dev`.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-11.shahmirsultan-learn-mcp.workers.dev"),
			// A secret: .dev.vars locally, and in production set by you in your own
			// terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The sign-in database: D1 learn-mcp-step-11-auth. Better Auth keeps
			// users, sessions, companies (organizations), members and OAuth clients
			// and tokens here. Sales data lives in Neon (HYPERDRIVE). Its
			// migrations live in ./migrations; apply them with
			// `npx cf d1 migrations apply <database-id> --dir migrations --local`
			// (cf d1 is REMOTE unless you add --local, the opposite of Wrangler).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-11-auth",
				id: "7ad9e5d5-5f6c-4cfc-a61b-406baf61c799",
			}),
			// Per-company settings cache (KV namespace learn-mcp-step-11-settings).
			// Neon holds the settings (table company_settings, row-level security);
			// KV keeps a copy under "org:<orgId>:settings", so a cached answer is
			// only ever one company's. update_company_settings deletes the key.
			SETTINGS_CACHE: bindings.kv({
				id: "71d9970fe0014a50abe21bcf78f3a7ee",
			}),
			// One UserState object per signed-in user per company (draft order, rate
			// limit). `worker` is this Worker itself, so change it with the name above
			// when you copy the step. Only src/state/index.ts uses this binding.
			USER_STATE: bindings.durableObject({
				worker: "learn-mcp-step-11",
				exportName: "UserState",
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
			// The business database: Hyperdrive config learn-mcp-step-11, in front of
			// the step-11 Neon branch's DIRECT (non -pooler) endpoint, as the
			// connector role stockroom_app. Hyperdrive holds the password and pools
			// the connections. Query caching is OFF: the cache can't see which
			// company a transaction set, so it could hand one company another's
			// rows (book lesson 19.9). Locally, `npm run dev` connects straight to
			// step-11-dev using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the git-ignored .env file.
			HYPERDRIVE: bindings.hyperdrive({
				id: "235194e504b24e6aa71cc67efb964392",
			}),
			// No HYPERDRIVE_ENTERPRISE_1 here. Step 11 has one Hyperdrive config, the
			// account's 10th and last on the free plan, because every earlier step
			// stays live while it is graded. So this deployed Worker can't serve a
			// company on a dedicated database: the tenant router refuses it (503)
			// and never falls back to the shared tables. The tests bind a dedicated
			// database themselves (vitest.config.ts). To serve one live, create
			// learn-mcp-step-11-enterprise-1 and add the binding back, as in step 10.
		},
	},
});
