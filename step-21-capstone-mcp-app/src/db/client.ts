import { Client } from "pg";
import { inSpan } from "../observe/spans";
import { errorText } from "../redact";

/**
 * Runs `fn` with a fresh connection to one business database (Neon Postgres),
 * then always closes it. Which database is the tenant router's choice
 * (src/db/router.ts): the shared one, or a company's dedicated one.
 *
 * Only src/db/tenant.ts (forTenant) calls this. Everything else goes through
 * forTenant, which wraps the connection in a transaction for one company.
 *
 * The connection goes through Cloudflare Hyperdrive (the HYPERDRIVE binding),
 * as the connector role stockroom_app (migration 0001), which can read and
 * record a company's data but can't change the schema and has no BYPASSRLS. The
 * Worker holds no database password: Hyperdrive stores it, and hands the
 * Worker a connection string to its own nearby pool.
 *
 * A new Client for every call, never one kept in module scope: a Worker must
 * not hold state between requests, and a socket opened for one request can't
 * be reused by another. That used to mean a full TCP + TLS + Postgres login
 * to Neon on every tool call; now `connect()` reaches Hyperdrive, which keeps
 * warm connections to Neon and lends one out for each transaction. end()
 * gives it back to the pool; it doesn't close Neon's connection.
 *
 * Locally, `npm run dev` connects straight to a dev branch, if there is one (no
 * pooling, no caching) using CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE
 * from the git-ignored .env file (`npm run db:set-app-password` writes it).
 */
export async function withDb<T>(connectionString: string, fn: (db: Client) => Promise<T>): Promise<T> {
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
    console.error("[db] connection error:", errorText(err));
  });

  await inSpan("db connect", { "db.system.name": "postgresql" }, () => client.connect());
  try {
    return await fn(client);
  } finally {
    // end() can itself fail on an already-broken socket; that must not hide
    // fn's real result or error.
    await client.end().catch((err: Error) => console.error("[db] close failed:", errorText(err)));
  }
}
