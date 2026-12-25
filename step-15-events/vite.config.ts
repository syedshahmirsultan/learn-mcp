import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf builds this Worker with Vite and Cloudflare's Vite plugin, which reads
// cloudflare.config.ts. Build settings live here, not in cloudflare.config.ts.
export default defineConfig({
	plugins: [cloudflare()],
	resolve: {
		// Some packages import Zod as "zod/v4" and others as "zod". The bundle
		// would include two copies, and the Worker stops at startup with
		// "ZodLazy is not a constructor". This makes both names one copy.
		alias: {
			"zod/v4": "zod",
		},
	},
});
