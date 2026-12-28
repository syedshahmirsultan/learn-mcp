import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

/**
 * How the auth server fetches a Client ID Metadata Document (CIMD) on Workers.
 *
 * With CIMD, a client's ID is an HTTPS URL, for example ChatGPT's
 * https://chatgpt.com/oauth/client.json. When a client we haven't seen
 * connects, Better Auth's cimd() plugin fetches that URL through this
 * function, validates the JSON and stores the client.
 *
 * Better Auth only ships a Node.js fetcher (@better-auth/cimd/node), because
 * the safe version needs low-level DNS and socket control. Workers has no
 * such control, so this is the Workers version, and it relies on these
 * guarantees instead:
 *
 * - The plugin itself rejects client_id URLs that aren't HTTPS or that name
 *   loopback, private, link-local or cloud-metadata hosts before calling us.
 * - fetch() from a Worker goes out through Cloudflare's network, which can't
 *   reach your PC, your LAN or any private address, so DNS tricks that point
 *   a public name at a private IP don't reach anything internal.
 * - We never follow redirects (301, 302, 303, 307, 308): a redirect is handed
 *   back to the plugin, which refuses it, so a document can't bounce us to
 *   another host. 304 Not Modified is NOT a redirect: the plugin revalidates a
 *   cached document with If-None-Match and needs the 304 to come through.
 * - A timeout and a size cap, so a slow or huge "document" can't tie up the
 *   Worker.
 */

/** How long one metadata fetch may take before we give up. */
export const CIMD_FETCH_TIMEOUT_MS = 5_000;

/** Client metadata documents are tiny; anything bigger is refused. */
export const CIMD_MAX_BYTES = 64 * 1024;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const fetchClientMetadataResource: ClientMetadataResourceFetch = async (input, init) => {
  const signal = init?.signal
    ? AbortSignal.any([init.signal, AbortSignal.timeout(CIMD_FETCH_TIMEOUT_MS)])
    : AbortSignal.timeout(CIMD_FETCH_TIMEOUT_MS);

  const response = await fetch(input, {
    ...init,
    // "manual": give the 3xx back instead of following it.
    redirect: "manual",
    signal,
  });

  // A redirect goes back with no body, so nothing from the other host is used.
  if (REDIRECT_STATUSES.has(response.status)) {
    await response.body?.cancel();
    return new Response(null, { status: response.status, headers: response.headers });
  }

  // 304 has no body by definition: pass it straight through for revalidation.
  if (response.status === 304 || !response.body) return response;

  const declared = Number(response.headers.get("content-length") ?? "0");
  if (declared > CIMD_MAX_BYTES) {
    await response.body.cancel();
    throw new Error(`Client metadata document is larger than ${CIMD_MAX_BYTES} bytes`);
  }

  // Read at most CIMD_MAX_BYTES, even when Content-Length is missing or wrong.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > CIMD_MAX_BYTES) {
      await reader.cancel();
      throw new Error(`Client metadata document is larger than ${CIMD_MAX_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return new Response(new Blob(chunks), {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
};
