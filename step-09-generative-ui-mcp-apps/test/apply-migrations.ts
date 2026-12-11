import { applyD1Migrations, env } from "cloudflare:test";

// Give the test D1 database Better Auth's tables before any test runs.
// Already-applied migrations are skipped, so this is safe in every file.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
