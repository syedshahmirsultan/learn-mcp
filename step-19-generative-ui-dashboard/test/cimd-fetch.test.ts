import { afterEach, describe, expect, it, vi } from "vitest";
import { CIMD_MAX_BYTES, fetchClientMetadataResource } from "../src/auth/cimd-fetch";

// Our Workers fetcher for Client ID Metadata Documents, with the network
// replaced by a stub so each case is exact.

const DOC_URL = "https://app.stockroom-test.com/oauth/client.json";

function stubNetwork(response: Response) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
}

afterEach(() => vi.restoreAllMocks());

describe("CIMD fetcher", () => {
  it.each([301, 302, 303, 307, 308])("hands a %i redirect back without following it", async (status) => {
    const network = stubNetwork(
      new Response("<html>moved</html>", { status, headers: { Location: "https://evil.example/client.json" } }),
    );

    const res = await fetchClientMetadataResource(DOC_URL, { redirect: "follow" });

    // Asked the platform not to follow redirects, even though the caller said "follow"...
    expect(network).toHaveBeenCalledTimes(1);
    expect(network.mock.calls[0][1]?.redirect).toBe("manual");
    // ...and returned the 3xx itself (which the CIMD plugin rejects), with no body.
    expect(res.status).toBe(status);
    expect(res.body).toBeNull();
  });

  it("lets 304 Not Modified through, so a cached document can be revalidated", async () => {
    const network = stubNetwork(new Response(null, { status: 304, headers: { ETag: '"v1"' } }));

    const res = await fetchClientMetadataResource(DOC_URL, { headers: { "If-None-Match": '"v1"' } });

    expect(res.status).toBe(304);
    expect(res.headers.get("ETag")).toBe('"v1"');
    // The conditional header reached the network unchanged.
    expect(new Headers(network.mock.calls[0][1]?.headers).get("If-None-Match")).toBe('"v1"');
  });

  it("returns a normal 200 document", async () => {
    stubNetwork(Response.json({ client_id: DOC_URL, client_name: "Test" }, { headers: { ETag: '"v2"' } }));
    const res = await fetchClientMetadataResource(DOC_URL);
    expect(res.status).toBe(200);
    expect(res.headers.get("ETag")).toBe('"v2"');
    expect(await res.json()).toEqual({ client_id: DOC_URL, client_name: "Test" });
  });

  it("refuses a document that says it is too big", async () => {
    stubNetwork(new Response("{}", { headers: { "Content-Length": String(CIMD_MAX_BYTES + 1) } }));
    await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow(/larger than/);
  });

  it("refuses a document that turns out too big while streaming", async () => {
    const big = new Uint8Array(CIMD_MAX_BYTES + 10);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(big.subarray(0, 40_000));
        controller.enqueue(big.subarray(40_000));
        controller.close();
      },
    });
    stubNetwork(new Response(stream));
    await expect(fetchClientMetadataResource(DOC_URL)).rejects.toThrow(/larger than/);
  });
});
