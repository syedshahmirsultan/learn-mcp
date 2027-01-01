import { timingSafeEqual } from "node:crypto";
import type { DeliveryError } from "../state/company-events";
import { resolvesToPublic } from "./callback-url";

/**
 * Sending one signed request to a client's webhook, by the Standard Webhooks
 * rules the Events extension uses:
 * https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md
 */

/** The whole attempt: the address lookup, the request and the answer. */
export const WEBHOOK_TIMEOUT_MS = 5_000;

/** The most we read of an answer. Only the answer to a challenge is read at all. */
const MAX_ANSWER_BYTES = 4 * 1024;

export interface Target {
  url: string;
  secrets: string[];
  subscriptionId: string;
}

export type SendResult = { ok: true; response: Response } | { ok: false; error: DeliveryError; status?: number };

/** A client's signing secret: "whsec_" and then 24 to 64 bytes in base64. */
export function isWebhookSecret(secret: string): boolean {
  const base64 = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1];
  if (!base64 || base64.length % 4 !== 0) return false;
  const { length } = Buffer.from(base64, "base64");
  return length >= 24 && length <= 64;
}

/** webhook-signature: one "v1,<HMAC>" for each secret, over the exact text that is sent. */
export async function signatureFor(secrets: string[], webhookId: string, timestamp: number, body: string): Promise<string> {
  const text = new TextEncoder().encode(`${webhookId}.${timestamp}.${body}`);
  const signatures = await Promise.all(
    secrets.map(async (secret) => {
      const bytes = Buffer.from(secret.slice("whsec_".length), "base64");
      const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      return `v1,${Buffer.from(await crypto.subtle.sign("HMAC", key, text)).toString("base64")}`;
    }),
  );
  return signatures.join(" ");
}

export async function sendWebhook(target: Target, webhookId: string, payload: object): Promise<SendResult> {
  // Written out once: the signature covers these exact characters.
  const body = JSON.stringify(payload);
  const signal = AbortSignal.timeout(WEBHOOK_TIMEOUT_MS);
  const timedOut = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  timedOut.catch(() => {}); // it also fires when nobody is waiting any more

  try {
    // Before every request, because a name can point somewhere new each time.
    if (!(await Promise.race([resolvesToPublic(target.url), timedOut]))) return { ok: false, error: "connection_refused" };

    const timestamp = Math.floor(Date.now() / 1000);
    const response = await fetch(target.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signatureFor(target.secrets, webhookId, timestamp, body),
        "X-MCP-Subscription-Id": target.subscriptionId,
      },
      body,
      // Give a 3xx back, don't follow it: it could lead to an address nobody checked.
      redirect: "manual",
      signal,
    });
    if (response.ok) return { ok: true, response };
    await response.body?.cancel();
    return { ok: false, error: errorFor(response.status), status: response.status };
  } catch (err) {
    return { ok: false, error: (err as Error).name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
}

/** Cloudflare answers with its own 52x and 530 codes when it can't reach the other side. */
function errorFor(status: number): DeliveryError {
  if (status === 522 || status === 524) return "timeout";
  if (status === 525 || status === 526) return "tls_error";
  if (status === 521 || status === 523 || status === 530) return "connection_refused";
  return status >= 500 ? "http_5xx" : "http_4xx"; // a refused redirect counts as http_4xx
}

/**
 * Does the endpoint WANT these events? Without this, a user could subscribe
 * somebody else's website and have us flood it. We send a random challenge,
 * and only an endpoint that knows about the subscription sends it back.
 * Returns what went wrong, or null.
 */
export async function verifyEndpoint(target: Target): Promise<DeliveryError | null> {
  const challenge = randomId();
  const result = await sendWebhook(target, `msg_verification_${randomId()}`, { type: "verification", challenge });
  if (!result.ok) return result.error;
  try {
    const answer = JSON.parse(await readSome(result.response)) as { challenge?: unknown } | null;
    return typeof answer?.challenge === "string" && sameText(answer.challenge, challenge) ? null : "challenge_failed";
  } catch {
    return "challenge_failed";
  }
}

/** Tells the endpoint its subscription has ended because the user lost access. Tried once: nothing depends on it. */
export const sendTerminated = (target: Target) =>
  sendWebhook(target, `msg_terminated_${randomId()}`, {
    type: "terminated",
    error: { code: -32024, message: "Forbidden", data: { reason: "Access revoked" } },
  });

const randomId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");

/** Compares in constant time, so the time it takes says nothing about how much was right. */
function sameText(a: string, b: string): boolean {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
}

async function readSome(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_ANSWER_BYTES) throw new Error("answer too long"); // leaving the loop cancels the rest
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}
