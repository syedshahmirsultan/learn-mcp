import { applyD1Migrations, env, listDurableObjectIds, runInDurableObject } from "cloudflare:test";
import { beforeEach } from "vitest";

// Give the test D1 database Better Auth's tables before any test runs.
// Already-applied migrations are skipped, so this is safe in every file.
await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);

// The write limit (20 per user per minute) is real in tests too, and one test
// user makes many calls. Start every test with a full allowance, so a fast
// machine doesn't fail tests that have nothing to do with the limit.
beforeEach(async () => {
  for (const id of await listDurableObjectIds(env.USER_STATE)) {
    await runInDurableObject(env.USER_STATE.get(id), (_instance, ctx) => {
      ctx.storage.sql.exec("DELETE FROM write_calls");
    });
  }
});
