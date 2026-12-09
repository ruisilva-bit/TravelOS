// Pixabay photos (the primary free photo source). This file holds the rules: which hosts may be fetched, how an
// API answer is read (anything unexpected is dropped, never passed through) and the credits of an imported
// photo. No I/O here. The browser never sees an upstream address: it gets ids, and our own thumbnail route.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image-record.js";
import { PlaceLookupUnavailableError } from "./place-lookup.js";
import { httpsUrlOrNull, isNonEmptyObject, text } from "./upstream-values.js";

export const PIXABAY_API_ORIGIN = "https://pixabay.com";
export const PIXABAY_CDN_HOST = "cdn.pixabay.com";
export const PIXABAY_LICENCE = "Pixabay Content License";
export const PIXABAY_LICENCE_URL = "https://pixabay.com/service/license-summary/";
export const PIXABAY_SEARCH_LIMIT = 24;

/** The key file is missing or unreadable: the route answers 503 PIXABAY_NOT_CONFIGURED. */
export class PixabayNotConfiguredError extends Error {
  readonly code = "PIXABAY_NOT_CONFIGURED" as const;

  constructor() {
    super("PIXABAY_NOT_CONFIGURED");
    this.name = "PixabayNotConfiguredError";
  }
}

/** The id is unknown to Pixabay (or its pictures are not on the allowed hosts): the route answers 422. */
export class PixabayImportRefusedError extends Error {
  readonly code = "PIXABAY_NOT_IMPORTABLE" as const;

  constructor() {
    super("PIXABAY_NOT_IMPORTABLE");
    this.name = "PixabayImportRefusedError";
  }
}

/** What the browser may know about a found photo (no upstream address). */
export interface PixabayPhoto {
  readonly id: number;
  readonly author: string | null;
  readonly pageUrl: string;
  readonly tags: string;
  readonly width: number;
  readonly height: number;
}

/** A found photo with the two addresses the server needs (never sent to the browser). */
export interface PixabayHit extends PixabayPhoto {
  readonly thumbUrl: string;
  readonly largeUrl: string;
}

/**
 * Only https://pixabay.com/ and https://cdn.pixabay.com/ (https, no port, no user details, no spaces): where a
 * picture or page address may come from. Prefix matching on the whole origin leaves no room for look-alike hosts.
 */
export const isAllowedPixabayHost = (address: string): boolean =>
  httpsUrlOrNull(address) !== null &&
  (address.startsWith(`${PIXABAY_API_ORIGIN}/`) ||
    address.startsWith(`https://${PIXABAY_CDN_HOST}/`));

/** A Pixabay photo id: a positive integer. Anything else is an input error (400), never sent upstream. */
export const normalizePixabayId = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > 1e12) {
    throw new InputValidationError("Pixabay photo id is invalid");
  }
  return value;
};

const positiveInteger = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 100_000
    ? value
    : null;

/** The photos of an API answer; records that are not what we expect are left out. */
export const pixabayHitsFrom = (raw: unknown, limit: number): PixabayHit[] => {
  if (!isNonEmptyObject(raw) || !Array.isArray(raw["hits"]))
    throw new PlaceLookupUnavailableError();
  const hits: PixabayHit[] = [];
  for (const entry of raw["hits"]) {
    if (hits.length >= limit) break;
    if (!isNonEmptyObject(entry)) continue;
    const id = entry["id"];
    const pageUrl = typeof entry["pageURL"] === "string" ? entry["pageURL"] : "";
    const thumbUrl = entry["webformatURL"];
    const largeUrl = entry["largeImageURL"];
    const width = positiveInteger(entry["imageWidth"]);
    const height = positiveInteger(entry["imageHeight"]);
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id < 1 ||
      typeof thumbUrl !== "string" ||
      typeof largeUrl !== "string" ||
      !isAllowedPixabayHost(pageUrl) ||
      !isAllowedPixabayHost(thumbUrl) ||
      !isAllowedPixabayHost(largeUrl) ||
      width === null ||
      height === null
    ) {
      continue;
    }
    hits.push({
      id,
      author: text(entry["user"], 120),
      pageUrl,
      tags: text(entry["tags"], 200) ?? "",
      width,
      height,
      thumbUrl,
      largeUrl,
    });
  }
  return hits;
};

export const photoOfHit = (hit: PixabayHit): PixabayPhoto => ({
  id: hit.id,
  author: hit.author,
  pageUrl: hit.pageUrl,
  tags: hit.tags,
  width: hit.width,
  height: hit.height,
});

/** The credits kept with an imported photo and shown on the proposal. */
export const pixabayAttribution = (hit: PixabayPhoto): QuoteImageAttribution => ({
  author: hit.author,
  licence: PIXABAY_LICENCE,
  licenceUrl: PIXABAY_LICENCE_URL,
  sourceUrl: hit.pageUrl,
});
