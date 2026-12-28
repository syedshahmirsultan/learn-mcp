/**
 * The connector role (stockroom_app, made by migration 0006) needs a
 * password on each branch, and the password must never be committed. This
 * gives it a new random one, using the OWNER connection, and returns the
 * connector's own connection string for the same host and database.
 *
 * Used by `npm run db:set-app-password` and by the tests (test/db/).
 * Runs in Node, never in the Worker.
 */
import { randomBytes } from "node:crypto";
import pg from "pg";

export const APP_ROLE = "stockroom_app";

export async function setAppRolePassword(ownerUrl: string): Promise<string> {
  // 32 random bytes: far more than the ~60 bits Neon asks for. base64url has
  // no characters that need escaping in a URL.
  const password = randomBytes(32).toString("base64url");

  const client = new pg.Client({ connectionString: ownerUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    // ALTER ROLE can't take $1 parameters, so the value is quoted by the
    // driver. It is our own random base64url string, never user input.
    await client.query(`ALTER ROLE ${APP_ROLE} WITH PASSWORD ${client.escapeLiteral(password)}`);
  } finally {
    await client.end().catch(() => {});
  }

  const url = new URL(ownerUrl);
  url.username = APP_ROLE;
  url.password = password;
  return url.toString();
}
