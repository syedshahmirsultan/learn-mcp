import { createHmac } from "node:crypto";
import { vi } from "vitest";
import { lookup } from "../src/events/callback-url";

/** A pretend webhook endpoint, https://hooks.example.com/<anything>, in place of the network. */
export interface Received {
  url: string;
  headers: Headers;
  text: string;
  body: any;
  redirect: string | undefined;
}

export function webhookReceiver() {
  const received: Received[] = [];
  const state = {
    /** Every request, challenges too. */
    received,
    events: () => received.filter((r) => r.body.eventId),
    /** What an event gets as its answer. */
    respond: (_request: Received): Response | Promise<Response> => new Response(null, { status: 204 }),
    respondToChallenge: (challenge: string): Response => Response.json({ challenge }),
    /** What the host resolves to. */
    addresses: ["93.184.215.14", "2606:2800:21f:cb07:6820:80da:af6b:8b2c"],
  };
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (new URL(url).hostname !== "hooks.example.com") return realFetch(input, init);
    const text = String(init?.body);
    const request: Received = { url, headers: new Headers(init?.headers), text, body: JSON.parse(text), redirect: init?.redirect };
    received.push(request);
    return request.body.type === "verification" ? state.respondToChallenge(request.body.challenge) : state.respond(request);
  });
  vi.spyOn(lookup, "addressesOf").mockImplementation(async () => state.addresses);
  return state;
}

/** Checks a signature the way a receiver would, with Node's crypto, not with our own code. */
export function verifies({ headers, text }: Received, secret: string): boolean {
  const signed = `${headers.get("webhook-id")}.${headers.get("webhook-timestamp")}.${text}`;
  const expected = createHmac("sha256", Buffer.from(secret.replace("whsec_", ""), "base64")).update(signed).digest("base64");
  return (headers.get("webhook-signature") ?? "").split(" ").includes(`v1,${expected}`);
}

export const newSecret = () => `whsec_${Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64")}`;
