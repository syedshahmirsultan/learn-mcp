import dns from "node:dns";
import { BlockList } from "node:net";

/**
 * Where may a webhook go? The client picks the URL, and this server then sends
 * requests to it, so without a check a user could aim us at a private address
 * (SSRF: making a server reach what the attacker can't).
 *
 * Two checks, both our own:
 *
 * 1. callbackUrlProblem reads the URL: https only, a public name, no password
 *    in it. Done when the client subscribes.
 * 2. resolvesToPublic looks the name up and checks EVERY address behind it.
 *    Done before EVERY request, not only at the start: whoever owns a domain
 *    can point it at a public address today and at 10.0.0.5 tomorrow.
 *
 * ./webhook.ts adds the third rule: redirects are never followed.
 *
 * WHAT IS LEFT: fetch() looks the name up again itself, and a Worker can't tell
 * it which address to use. So a name that changes in the moment between our
 * lookup and fetch's passes our check. Cloudflare's own block on private
 * addresses is behind it, but that is their rule, not ours (see NOTES.md).
 */

/** Names that mean "this machine" or "this network". */
const LOCAL_NAMES = /(^|\.)(localhost|local|internal|intranet|lan|home|corp|home\.arpa|test|invalid|onion)$/;

/** What is wrong with this callback URL, or null. The text is safe to show. */
export function callbackUrlProblem(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return "delivery.url is not a valid URL";
  }
  if (url.protocol !== "https:") return "delivery.url must start with https://";
  if (url.username || url.password) return "delivery.url must not contain a user name or password";
  // URL has already turned odd spellings of an address (0x7f.1, 2130706433) into the usual one.
  const host = url.hostname.replace(/\.$/, "");
  // Any number address is refused, public ones too: a real receiver has a name, and its certificate needs one.
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) return "delivery.url must use a host name, not an IP address";
  if (!host.includes(".") || LOCAL_NAMES.test(host)) return "delivery.url must point to a public host, not a local one";
  return null;
}

// The ranges that aren't on the public internet, from IANA's special-purpose
// registry: https://www.iana.org/assignments/iana-ipv4-special-registry/
const notPublicV4 = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // shared by internet providers
  ["127.0.0.0", 8], // this machine
  ["169.254.0.0", 16], // link-local, and cloud metadata services
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24],
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // old 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // network testing
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and broadcast
] as const) {
  notPublicV4.addSubnet(network, bits, "ipv4");
}

// IPv6 the other way round: only 2000::/3 is public, minus these parts of it.
// So ::1, fc00:: and IPv4 addresses written as IPv6 are all refused.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const notPublicV6 = new BlockList();
notPublicV6.addSubnet("2001::", 23, "ipv6"); // special uses, such as Teredo tunnels
notPublicV6.addSubnet("2001:db8::", 32, "ipv6"); // documentation
notPublicV6.addSubnet("2002::", 16, "ipv6"); // 6to4: hides an IPv4 address
notPublicV6.addSubnet("3fff::", 20, "ipv6"); // documentation

export function isPublicAddress(address: string): boolean {
  if (address.includes(":")) return globalV6.check(address, "ipv6") && !notPublicV6.check(address, "ipv6");
  return /^\d+\.\d+\.\d+\.\d+$/.test(address) && !notPublicV4.check(address, "ipv4");
}

/** An object, so the tests can replace the lookup. */
export const lookup = {
  /** Every IPv4 and IPv6 address of a host. Empty when the name doesn't exist. */
  async addressesOf(host: string): Promise<string[]> {
    const none = (err: { code?: string }) => {
      // "No such record" is an answer. Anything else means we don't know, and then we don't send.
      if (err.code === "ENOTFOUND" || err.code === "ENODATA") return [];
      throw err;
    };
    const [v4, v6] = await Promise.all([dns.promises.resolve4(host).catch(none), dns.promises.resolve6(host).catch(none)]);
    return [...v4, ...v6];
  },
};

/** True only when the host has an address and ALL its addresses are public. */
export async function resolvesToPublic(url: string): Promise<boolean> {
  const addresses = await lookup.addressesOf(new URL(url).hostname);
  return addresses.length > 0 && addresses.every(isPublicAddress);
}
