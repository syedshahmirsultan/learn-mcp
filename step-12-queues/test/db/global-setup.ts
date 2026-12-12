import { CLEANUP_ENV, dropTestDatabase, type Cleanup } from "./test-database.ts";

/**
 * vitest.config.ts makes the test database before the Workers runtime starts.
 * This runs once after ALL test files finish and deletes it again.
 */
export default function setup() {
  return async function teardown() {
    const saved = process.env[CLEANUP_ENV];
    if (!saved) return;
    await dropTestDatabase(JSON.parse(saved) as Cleanup);
  };
}
