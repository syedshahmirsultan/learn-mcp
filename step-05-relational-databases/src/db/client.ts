import { env } from "cloudflare:workers";
import { Client } from "pg";

/**
 * Runs `fn` with a fresh connection to the business database (Neon Postgres),
 * then always closes it.
 *
 * A new Client for every call, never one kept in module scope: a Worker must
 * not hold state between requests, and a socket opened for one request can't
 * be reused by another. Step 6 puts Hyperdrive in front of Neon, which keeps
 * warm connections for us; only the connection string changes then.
 *
 * DATABASE_URL is a secret: `wrangler secret put DATABASE_URL` in production,
 * .dev.vars for `npm run dev`. Use Neon's pooled (-pooler) string here.
 */
export async function withDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const connectionString = env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set. Add it to .dev.vars, or run `wrangler secret put DATABASE_URL`.");
  }

  const client = new Client({
    connectionString,
    // Fail fast instead of hanging the MCP request if Neon can't be reached.
    connectionTimeoutMillis: 10_000,
    query_timeout: 15_000,
  });

  // A Client is an EventEmitter. If the connection drops while no query is
  // running (Neon restarts, the network blips), it emits "error". With no
  // listener, Node's rules make that an unhandled error that takes down the
  // whole request. With this listener it's logged, and the query that was
  // waiting (if any) still rejects normally, so the tool can report it.
  client.on("error", (err) => {
    console.error("[db] connection error:", err.message);
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    // end() can itself fail on an already-broken socket; that must not hide
    // fn's real result or error.
    await client.end().catch((err: Error) => console.error("[db] close failed:", err.message));
  }
}

/**
 * Like withDb, inside a READ ONLY transaction: Postgres itself refuses any
 * INSERT, UPDATE or DELETE, so a read-only tool can't change data even if a
 * query is wrong.
 */
export async function withReadOnlyDb<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  return withDb(async (db) => {
    await db.query("BEGIN READ ONLY");
    try {
      const result = await fn(db);
      await db.query("COMMIT");
      return result;
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  });
}
