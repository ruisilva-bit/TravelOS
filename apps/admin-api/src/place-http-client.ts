// The one outbound client of the place lookups: a GET with a timeout that returns parsed JSON. Redirects are
// refused (a redirect could leave the expected host), the body is size-capped and only https is used.

import {
  PLACE_LOOKUP_TIMEOUT_MS,
  type PlaceHttpClient,
  type PlaceLookupClock,
} from "@travelos/backend-core";

const MAX_JSON_CHARACTERS = 2 * 1024 * 1024;

/** Identifies the tool to OpenStreetMap and Wikimedia (their policy); no person name, no e-mail. */
export const PLACE_LOOKUP_USER_AGENT = "TravelOS/0.1.0 (internal travel agency tool)";
export const placeLookupUserAgent = (): string => PLACE_LOOKUP_USER_AGENT;

export const createFetchPlaceHttpClient = (fetchImpl: typeof fetch = fetch): PlaceHttpClient => ({
  async getJson(address, headers) {
    const url = new URL(address);
    if (url.protocol !== "https:") throw new Error("Place lookup refused a non-https address");
    const response = await fetchImpl(url, {
      headers: { ...headers },
      redirect: "error",
      signal: AbortSignal.timeout(PLACE_LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("Place lookup upstream refused");
    if (Number(response.headers.get("content-length") ?? "0") > MAX_JSON_CHARACTERS) {
      throw new Error("Place lookup answer is too large");
    }
    const text = await response.text();
    if (text.length > MAX_JSON_CHARACTERS) throw new Error("Place lookup answer is too large");
    return JSON.parse(text) as unknown;
  },
  async getBytes(address, maxBytes) {
    const url = new URL(address);
    if (url.protocol !== "https:") throw new Error("Place lookup refused a non-https address");
    const response = await fetchImpl(url, {
      redirect: "error",
      signal: AbortSignal.timeout(PLACE_LOOKUP_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("Place lookup upstream refused");
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > maxBytes) throw new Error("Place lookup picture is too large");
    if (response.body === null) throw new Error("Place lookup picture has no body");
    // The body is read chunk by chunk and stopped at the cap, so a long answer never fills memory.
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Place lookup picture is too large");
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  },
});

/** The real clock for the place lookups: wall time and a timer. */
export const placeLookupClock: PlaceLookupClock = {
  now: () => Date.now(),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};
