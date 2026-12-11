import { bindings, defineConfig } from "cf/config";
// Imported with the cf-worker attribute so TypeScript infers the Worker's
// exports (exports.default in the tests) from the real module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// The Worker's deploy configuration for the Cloudflare CLI (cf 1.0). It
// replaces step 08's wrangler.jsonc (converted with `cf migrate`). Build
// settings, such as the zod alias, live in vite.config.ts instead.
export default defineConfig({
	worker: {
		// One Worker per step, so earlier steps stay live while they are graded.
		name: "learn-mcp-step-09",
		entrypoint,
		// Step 09 was created on 2026-12-10 (UTC), but the newest runtime cf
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
			BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-09.shahmirsultan-learn-mcp.workers.dev"),
			// A secret: .dev.vars locally, and in production set by you in your own
			// terminal with `npx cf workers secrets update BETTER_AUTH_SECRET`.
			BETTER_AUTH_SECRET: bindings.secret(),
			// The sign-in database: D1 learn-mcp-step-09-auth. Better Auth keeps
			// users, sessions, companies (organizations), members and OAuth clients
			// and tokens here. Sales data lives in Neon (HYPERDRIVE). Its
			// migrations live in ./migrations; apply them with
			// `npx cf d1 migrations apply <database-id> --dir migrations --local`
			// (cf d1 is REMOTE unless you add --local, the opposite of Wrangler).
			AUTH_DB: bindings.d1({
				name: "learn-mcp-step-09-auth",
				id: "d01ca4d1-b759-4390-9cc7-d1991aa8cd8f",
			}),
			// Per-company settings cache (KV namespace learn-mcp-step-09-settings).
			// Neon holds the settings (table company_settings, row-level security);
			// KV keeps a copy under "org:<orgId>:settings", so a cached answer is
			// only ever one company's. update_company_settings deletes the key.
			SETTINGS_CACHE: bindings.kv({
				id: "2ee24db0fc884b85a395770c78f40459",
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
			// The business database: Hyperdrive config learn-mcp-step-09, in front of
			// the step-09 Neon branch's DIRECT (non -pooler) endpoint, as the
			// connector role stockroom_app. Hyperdrive holds the password and pools
			// the connections. Query caching is OFF: the cache can't see which
			// company a transaction set, so it could hand one company another's
			// rows (book lesson 19.9). Locally, `npm run dev` connects straight to
			// step-09-dev using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
			// from the git-ignored .env file.
			HYPERDRIVE: bindings.hyperdrive({
				id: "35b126f3a86f470bb68b33ec6fe368c8",
			}),
			// The dedicated database of an enterprise-tier company (Hyperdrive config
			// learn-mcp-step-09-enterprise-1, caching off): Neon database
			// tenant_enterprise_1 on the same branch, same connector role. The
			// tenant router (src/db/router.ts) picks the binding, never a tool.
			HYPERDRIVE_ENTERPRISE_1: bindings.hyperdrive({
				id: "857013d1325a45a8950b21f7faaca949",
			}),
		},
	},
});
