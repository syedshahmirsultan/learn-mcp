/**
 * npm run stripe:setup -- staging       (run it yourself, in your own terminal)
 * npm run stripe:setup -- production
 *
 * Makes what this step needs at Stripe, in TEST MODE:
 *   - two products, Pro and Team, with a monthly price (src/billing/plans.ts)
 *   - the settings of Stripe's customer page: change card, switch plan, cancel
 *   - the webhook endpoint of that environment's Worker
 *
 * Both environments share the two products and the customer page. Each has a
 * webhook, and so a signing secret, of its own.
 *
 * It asks for your test key and doesn't show, save or print it. Run it as often
 * as you like: it looks first, and only adds or corrects what is missing.
 *
 * It never prints the webhook's signing secret. You copy that from Stripe's page.
 */
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import Stripe from "stripe";
import { deployedEnvironment } from "../environments.ts";
import { PAID_PLANS, PLANS, PORTAL_APP, WEBHOOK_EVENTS, WEBHOOK_PATH } from "../src/billing/plans.ts";

// First, so that a missing name stops it before it asks for the key.
const { url: base, worker } = deployedEnvironment(process.argv[2]);

const key = await askHidden("Paste your Stripe TEST secret key (sk_test_...), then press Enter. It stays hidden: ");
if (!/^(sk|rk)_test_\w+$/.test(key)) {
  console.error("That isn't a test key, so nothing was done. In Stripe, switch to test mode or a sandbox and copy the key that starts with sk_test_.");
  process.exit(1);
}
const stripe = new Stripe(key, { telemetry: false });

try {
  const prices: { product: string; prices: string[] }[] = [];
  for (const name of PAID_PLANS) prices.push({ product: PLANS[name].productId, prices: [await setUpPlan(name)] });
  await setUpPortal(prices);
  await setUpWebhook();
  console.log("\nDone. Next: copy the signing secret of this webhook at https://dashboard.stripe.com/test/webhooks");
} catch (err) {
  // Stripe's message names the problem, such as a missing permission, and hides the key.
  console.error(`\nStripe refused: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
}

async function setUpPlan(name: (typeof PAID_PLANS)[number]): Promise<string> {
  const plan = PLANS[name];
  const details = { name: `Stockroom Inventory ${plan.name}`, description: `${plan.toolCalls} tool calls a month` };
  const existing = await stripe.products.retrieve(plan.productId).catch((err) => {
    if (err instanceof Stripe.errors.StripeInvalidRequestError && err.code === "resource_missing") return null;
    throw err;
  });
  if (!existing) await stripe.products.create({ id: plan.productId, ...details });

  const wanted = { currency: "usd", unit_amount: plan.usd * 100 };
  const { data } = await stripe.prices.list({ product: plan.productId, active: true, limit: 100 });
  const price =
    data.find((p) => p.currency === wanted.currency && p.unit_amount === wanted.unit_amount && p.recurring?.interval === "month" && p.recurring.interval_count === 1) ??
    (await stripe.prices.create({ product: plan.productId, ...wanted, recurring: { interval: "month" } }));
  // The server sells the product's default price.
  await stripe.products.update(plan.productId, { ...details, active: true, default_price: price.id });
  console.log(`${plan.name}: $${plan.usd} a month (${existing ? "was there" : "made"})`);
  return price.id;
}

async function setUpPortal(products: { product: string; prices: string[] }[]): Promise<void> {
  const settings = {
    metadata: { app: PORTAL_APP },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      // A cancelled plan runs to the end of the month that was paid.
      subscription_cancel: { enabled: true, mode: "at_period_end" as const },
      // Switching charges or credits the difference at once.
      subscription_update: { enabled: true, default_allowed_updates: ["price" as const], proration_behavior: "always_invoice" as const, products },
    },
  };
  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = data.find((c) => c.metadata?.app === PORTAL_APP);
  if (ours) await stripe.billingPortal.configurations.update(ours.id, settings);
  else await stripe.billingPortal.configurations.create(settings);
  console.log(`Customer page: ${ours ? "was there, settings checked" : "made"}`);
}

async function setUpWebhook(): Promise<void> {
  const url = base + WEBHOOK_PATH;
  const { data } = await stripe.webhookEndpoints.list({ limit: 100 });
  const ours = data.find((w) => w.url === url);
  if (ours) await stripe.webhookEndpoints.update(ours.id, { enabled_events: [...WEBHOOK_EVENTS], disabled: false });
  // The version this code was written for, whatever the account's own default is.
  else await stripe.webhookEndpoints.create({ url, enabled_events: [...WEBHOOK_EVENTS], api_version: Stripe.API_VERSION as Stripe.WebhookEndpointCreateParams.ApiVersion, description: `${worker}: company plans` });
  console.log(`Webhook: ${url} (${ours ? "was there" : "made"})`);
}

/** Asks a question and shows nothing of what is typed or pasted. */
function askHidden(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    console.error("Run this in your own terminal: it has to ask you for the key.");
    process.exit(1);
  }
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const input = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve) => input.question("", (line) => (input.close(), console.log(), resolve(line.trim()))));
}
