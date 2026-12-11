import { bindings, defineConfig } from "cf/config";
// Imported with the cf-worker attribute so TypeScript infers the Worker's
// exports (exports.default in the tests) from the real module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's deploy configuration for the Cloudflare CLI (cf 1.0). It
// was converted from Wrangler in step 09 (`cf migrate`). Build
// settings, such as the zod alias, live in vite.config.ts instead.
export default defineConfig({
	worker: {
		// One Worker per step, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-10",
		entrypoint,
		// Step 10 was created on 2026-12-11 (UTC), but the newest runtime cf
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
		env: {
			// This Worker's public origin: Better Auth builds its issuer, discovery
			// documents and the MCP resource (BETTER_AUTH_URL + "/mcp") from it.
			// .dev.vars overrides it with http://localhost:8787 for `npm run dev`.
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-10.shahmirsultan-learn-mcp.workers.dev"),
			// A secret: .dev.vars locally, and in production set by you in your own
			// terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The sign-in database: D1 learn-mcp-step-10-auth. Better Auth keeps
			// users, sessions, companies (organizations), members and OAuth clients
			// and tokens here. Sales data lives in Neon (HYPERDRIVE). Its
			// migrations live in ./migrations; apply them with
			// `npx cf d1 migrations apply <database-id> --dir migrations --local`
			// (cf d1 is REMOTE unless you add --local, the opposite of Wrangler).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-10-auth",
				id: "e0955b55-e6de-4a6a-b936-185bfc6059e1",
			}),
			// Per-company settings cache (KV namespace learn-mcp-step-10-settings).
			// Neon holds the settings (table company_settings, row-level security);
			// KV keeps a copy under "org:<orgId>:settings", so a cached answer is
			// only ever one company's. update_company_settings deletes the key.
			SETTINGS_CACHE: bindings.kv({
				id: "bd4170690ebd47d4adae1eb53b624425",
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
			// The business database: Hyperdrive config learn-mcp-step-10, in front of
			// the step-10 Neon branch's DIRECT (non -pooler) endpoint, as the
			// connector role stockroom_app. Hyperdrive holds the password and pools
			// the connections. Query caching is OFF: the cache can't see which
			// company a transaction set, so it could hand one company another's
			// rows (book lesson 19.9). Locally, `npm run dev` connects straight to
			// step-10-dev using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the git-ignored .env file.
			HYPERDRIVE: bindings.hyperdrive({
				id: "8434e84b47ab4db39413ce4117847776",
			}),
			// The dedicated database of an enterprise-tier company (Hyperdrive config
			// learn-mcp-step-10-enterprise-1, caching off): Neon database
			// tenant_enterprise_1 on the same branch, same connector role. The
			// tenant router (src/db/router.ts) picks the binding, never a tool.
			HYPERDRIVE_ENTERPRISE_1: bindings.hyperdrive({
				id: "3f3ab5ab4a1245f88d1d7df6bc74cf47",
			}),
		},
	},
});
