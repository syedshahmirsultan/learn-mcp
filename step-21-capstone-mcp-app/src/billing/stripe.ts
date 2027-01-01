import { env } from "cloudflare:workers";
import Stripe from "stripe";

/**
 * The ONLY file that reads the two Stripe secrets (ARCHITECTURE.md, rule 3).
 *
 * Test mode only: a live key is refused, so this step can never take real money.
 */

/** The Stripe keys are missing, or still the placeholders of the first deploy. */
export class BillingNotSetUp extends Error {
  override name = "BillingNotSetUp";
}

/** A client for one request. None is kept: a Worker shares nothing between requests. */
export function stripeClient(): Stripe {
  const key = env.STRIPE_SECRET_KEY;
  // rk_ is a restricted key, which can do only what it was given (SECURITY.md, section 7).
  if (!/^(sk|rk)_test_\w+$/.test(key ?? "")) throw new BillingNotSetUp("The Stripe key is missing or isn't a test key");
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
    // Stripe waits for the webhook's answer, and a person for the link.
    timeout: 10_000,
    maxNetworkRetries: 1,
    telemetry: false,
  });
}

/**
 * The event, if Stripe really sent it; otherwise null.
 *
 * Stripe signs the exact bytes of the body, so they are checked as they came,
 * before anything reads them as JSON. The signature includes the time, and one
 * older than five minutes is refused, so a copied request can't be used later.
 */
export async function verifiedEvent(request: Request): Promise<Stripe.Event | null> {
  const signingKey = env.STRIPE_WEBHOOK_SECRET;
  if (!signingKey?.startsWith("whsec_")) throw new BillingNotSetUp("The Stripe webhook's signing secret is missing");
  const signature = request.headers.get("Stripe-Signature");
  if (!signature) return null;
  const body = await request.text();
  try {
    // Async, because the Workers runtime has only asynchronous cryptography.
    return await Stripe.webhooks.constructEventAsync(body, signature, signingKey, undefined, Stripe.createSubtleCryptoProvider());
  } catch (err) {
    if (err instanceof Stripe.errors.StripeSignatureVerificationError) return null;
    throw err;
  }
}
