import { createRequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type { TenantContext } from "../tenant";

/** How long the user has to answer. Short, so an old confirmation is worth nothing. */
export const CONFIRM_SECONDS = 5 * 60;

/** Everything one confirmation is for. It is good for this, and for nothing else. */
export interface ConfirmationFor {
  /** "form": the user types a word in the client's form. "token": the two-call fallback. "url": the user opens a page (openOutside). */
  via: "form" | "token" | "url";
  /** The company and the user, from the verified token. Never from input. */
  caller: Pick<TenantContext, "orgId" | "userId">;
  tool: string;
  /** The tool's checked arguments, without confirmation_token. */
  args: object;
}

/** What travels inside the seal. The client can READ it (it is signed, not encrypted), so nothing private goes in. */
export interface Sealed {
  /** A random ID, so that each confirmation works once. */
  id: string;
  /** SHA-256 of the message the user was shown. */
  shown: string;
}

/**
 * THE BIND FUNCTION: exactly what a confirmation is tied to.
 *
 * The codec turns this text into a tag, using our secret key, and puts the tag
 * in the state. When the state comes back we build the text again, from the
 * request that brought it, and the codec compares the tags. It only protects
 * what is in this list: leave out the user, and a colleague could use it.
 *
 * JSON and not a join: with "a" + "bc" and "ab" + "c" a plain join gives the
 * same text for two different things. The expiry isn't here because the codec
 * puts it in the signed part itself.
 */
export function bindingOf({ via, caller, tool, args }: ConfirmationFor): string {
  return JSON.stringify([via, caller.orgId, caller.userId, tool, sortKeys(args)]);
}

/** A client may send the same arguments in another order; that must not look like a change. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, v]) => [key, sortKeys(v)]),
  );
}

/**
 * The SDK's codec for ONE confirmation. It signs with HMAC-SHA256, adds the
 * expiry and compares in constant time.
 *
 * It is made per call, not once for the server, because the SDK gives a bind
 * function the request's context, which doesn't have the tool's checked
 * arguments. Making one is cheap.
 */
export function sealFor(what: ConfirmationFor) {
  const codec = createRequestStateCodec<Sealed>({
    key: env.CONFIRMATION_SECRET,
    ttlSeconds: CONFIRM_SECONDS,
    bind: () => bindingOf(what),
  });
  return {
    seal: (content: Sealed, call: ServerContext) => codec.mint(content, call),
    /** Throws "malformed", "mac" (changed), "expired" or "bind" (for something or someone else). */
    open: (state: string, call: ServerContext) => codec.verify(state, call),
  };
}
