import { bindings, defineConfig, exports } from "cf/config";
// Imported with the cf-worker attribute so TypeScript infers the Worker's
// exports (exports.default in the tests) from the real module.
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { ENVIRONMENTS, type Environment } from "./environments.ts";

/**
 * The mode picks the environment: cf dev uses "development", the tests
 * "test", and a deploy "staging" or "production" (npm run deploy:staging,
 * npm run deploy:production). An unknown mode is an error, so a typing mistake
 * can't deploy anything.
 */
function environmentFor(mode: string | undefined): Environment {
	switch (mode) {
		case "production":
			return ENVIRONMENTS.production;
		case "staging":
			return ENVIRONMENTS.staging;
		case "development":
		case "test":
		// No mode: commands that only call the API, such as cf d1 list, and cf
		// workers types. They read this file but deploy nothing.
		case undefined:
			return ENVIRONMENTS.development;
		default:
			throw new Error(`Unknown mode "${mode}". Use development, staging or production.`);
	}
}

// The Worker's deploy configuration for the Cloudflare CLI (cf 1.0). It
// was converted from Wrangler in step 09 (`cf migrate`). Build
// settings, such as the zod alias, live in vite.config.ts instead.
//
// One configuration for every environment: what differs (names, IDs, address)
// is in environments.ts, so staging and production can't drift apart.
//
// CAREFUL: cf deploy WITHOUT --mode means production. Use the npm scripts.
export default defineConfig(({ mode }) => {
	const environment = environmentFor(mode);
	const { worker } = environment;
	return {
		// The third Cloudflare account (step 21 only). A deploy while signed in to
		// another one fails instead of landing there.
		accountId: "2a838155a85cdbaafb956bd025ad5eea",
		worker: {
			// Each environment is a Worker of its own, so it has its own Durable
			// Objects and secrets. Production keeps the step's name.
			name: worker,
			entrypoint,
			// Step 21 was created on 2027-01-01 (UTC), but the runtime that the
			// pinned cf 1.1.0 installs (workerd 2026-12-08) only supports dates up to 2026-12-08, so
			// we use the newest date it accepts. Dates from 2026-08-04 turn on Node.js
			// compatibility by default, so no nodejs_compat flag is needed.
			compatibilityDate: "2026-12-08",
			// Attached by cf deploy, with the DNS record and the certificate.
			domains: environment.domains,
			// Serve only the environment's one address. Preview URLs would run uploaded,
			// untested versions against the same sign-in database and secret, on a
			// host that doesn't match BETTER_AUTH_URL.
			// workers.dev is the address only while there is no custom domain.
			workersDev: environment.domains.length === 0,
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
				// One object per company: what it used of its plan this month (src/state/company-usage.ts).
				CompanyUsage: exports.durableObject({ storage: "sqlite" }),
			},
			env: {
				// This Worker's public origin: Better Auth builds its issuer, discovery
				// documents and the MCP resource (BETTER_AUTH_URL + "/mcp") from it.
				// A token made for one environment is refused by the others.
				BETTER_AUTH_URL: bindings.text(environment.url),
				// A secret: .dev.vars locally, and in production set by you in your own
				// terminal with `npx cf workers secrets update BETTER_AUTH_SECRET --worker <name>`.
				// Staging and production have different values.
				BETTER_AUTH_SECRET: bindings.secret(),
				// The HMAC key that seals confirmations (src/confirm), at least 32
				// bytes. Its own key, so changing it never signs anyone out. Set it with
				// `npx cf workers secrets update CONFIRMATION_SECRET --worker <name>`.
				CONFIRMATION_SECRET: bindings.secret(),
				// Stripe, test mode only. Only src/billing/stripe.ts reads them. Set them
				// with `npx cf workers secrets update STRIPE_SECRET_KEY --worker <name> --type secret_text`,
				// and the same for STRIPE_WEBHOOK_SECRET (SECURITY.md, section 7).
				STRIPE_SECRET_KEY: bindings.secret(),
				STRIPE_WEBHOOK_SECRET: bindings.secret(),
				// The sign-in database (D1), one per environment. Better Auth keeps
				// users, sessions, companies (organizations), members and OAuth clients
				// and tokens here. Business data lives in Neon (HYPERDRIVE). Its
				// migrations live in ./migrations; apply them with
				// `npx cf d1 migrations apply <database-id> --dir migrations --local`
				// (cf d1 is REMOTE unless you add --local, the opposite of Wrangler).
				AUTH_DB: bindings.d1({
					name: environment.authDb.name,
					id: environment.authDb.id,
				}),
				// One UserState object per signed-in user per company (rate limits,
				// used confirmations). `worker` is this Worker itself. Only src/state/index.ts uses this binding.
				USER_STATE: bindings.durableObject({
					worker,
					exportName: "UserState",
				}),
				// One CompanyUsage object per company. Only src/state/index.ts uses it.
				COMPANY_USAGE: bindings.durableObject({
					worker,
					exportName: "CompanyUsage",
				}),
				// The business database: one Hyperdrive config per environment, in front of
				// that environment's Neon branch (its DIRECT, non -pooler endpoint), as the
				// connector role stockroom_app. Hyperdrive holds the password and pools
				// the connections. Query caching is OFF: the cache can't see which
				// company a transaction set, so it could hand one company another's
				// rows (book lesson 19.9). Locally, `npm run dev` connects straight to
				// a dev branch using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
				// from the git-ignored .env file.
				HYPERDRIVE: bindings.hyperdrive({
					id: environment.hyperdrive.HYPERDRIVE,
				}),
				// No HYPERDRIVE_ENTERPRISE_1 here: no customer needs a database of its own
				// (NOTES.md). The router is ready for one, and the tests bind a dedicated
				// database themselves (vitest.config.ts). Without the binding, a company on
				// a dedicated database is refused (503) and never falls back to the shared
				// tables. To serve one live, create its Hyperdrive config, put the id in
				// environments.ts and add the binding here.
			},
		},
	};
});
