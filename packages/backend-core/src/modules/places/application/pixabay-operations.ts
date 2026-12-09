// Pixabay photo search, thumbnails and import source. The API key is read from a file on the server (never
// logged, never sent to the browser); every call is server side with the same identifying User-Agent, paced
// (Pixabay allows 100 requests per 60 s: one request a second), cached for 24 h (Pixabay requires it) and size-
// and time-limited. Any failure is PlaceLookupUnavailableError; the browser only ever gets ids and our thumbnails.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import { authorizeOperation } from "../../trip-operations/application/staff-trip-operations.js";
import { QUOTE_PERMISSION_REQUIREMENTS } from "../../quotes/application/staff-quote-operations.js";
import { sniffQuoteImageMime } from "../../quotes/domain/quote-image.js";
import {
  PIXABAY_API_ORIGIN,
  PIXABAY_SEARCH_LIMIT,
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  isAllowedPixabayHost,
  normalizePixabayId,
  photoOfHit,
  pixabayAttribution,
  pixabayHitsFrom,
  type PixabayHit,
  type PixabayPhoto,
} from "../domain/pixabay.js";
import {
  PlaceLookupUnavailableError,
  normalizePlaceQuery,
  placeQueryKey,
} from "../domain/place-lookup.js";
import {
  PLACE_CACHE_MAX_ENTRIES,
  PLACE_CACHE_TTL_MS,
  PHOTO_THUMB_CACHE_MAX_ENTRIES,
  PHOTO_THUMB_MAX_BYTES,
  buildUrl,
  createCache,
  createPacer,
  type PhotoThumb,
  type PlaceHttpClient,
  type PlaceLookupClock,
  type StaffPlaceOperationsDependencies,
} from "./place-lookup-operations.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image-record.js";

export const PIXABAY_API_MIN_INTERVAL_MS = 1_000;
export const PIXABAY_QUERY_MAX_LENGTH = 100;
/** A 640 px web format is far below this; a thumbnail is refused above it while it streams. */
export const PIXABAY_THUMB_MAX_BYTES = Math.max(PHOTO_THUMB_MAX_BYTES, 512 * 1024);
export const PIXABAY_HIT_CACHE_MAX_ENTRIES = 2_000;

/** Where the API key comes from. Null when it is not configured (or cannot be read). */
export interface PixabayKeySource {
  read(): Promise<string | null>;
}

/** The import side of Pixabay: the photo behind an id, and its bytes. */
export interface PixabayImageFile {
  readonly downloadUrl: string;
  readonly attribution: QuoteImageAttribution;
}

export interface PixabayImageSource {
  /** Null when the id is unknown. Throws PixabayNotConfiguredError or PlaceLookupUnavailableError. */
  resolve(pixabayId: number): Promise<PixabayImageFile | null>;
  /** Only Pixabay hosts are ever fetched; anything else is PlaceLookupUnavailableError. */
  download(url: string, maxBytes: number): Promise<Uint8Array>;
}

export interface PixabayClient {
  search(query: string): Promise<readonly PixabayHit[]>;
  /** From the cache of the last search, else one API lookup by id. Null when Pixabay does not know it. */
  hit(pixabayId: number): Promise<PixabayHit | null>;
  download(url: string, maxBytes: number): Promise<Uint8Array>;
}

export const createPixabayClient = (dependencies: {
  readonly http: PlaceHttpClient;
  readonly userAgent: string;
  readonly clock: PlaceLookupClock;
  readonly key: PixabayKeySource;
  readonly cacheTtlMs?: number;
}): PixabayClient => {
  const { http, clock } = dependencies;
  const ttl = dependencies.cacheTtlMs ?? PLACE_CACHE_TTL_MS;
  /** One rhythm for the API and the picture downloads: one request a second, whatever the host. */
  const apiPace = createPacer(PIXABAY_API_MIN_INTERVAL_MS, clock);
  const searches = createCache<readonly PixabayHit[]>(ttl, PLACE_CACHE_MAX_ENTRIES, clock);
  const hits = createCache<PixabayHit>(ttl, PIXABAY_HIT_CACHE_MAX_ENTRIES, clock);
  const headers = { "user-agent": dependencies.userAgent, accept: "application/json" };

  /** One paced API call; the key is added here and appears nowhere else. */
  const call = async (params: Readonly<Record<string, string>>): Promise<unknown> => {
    const key = await dependencies.key.read();
    if (key === null) throw new PixabayNotConfiguredError();
    await apiPace();
    try {
      return await http.getJson(buildUrl(PIXABAY_API_ORIGIN, "/api/", { key, ...params }), headers);
    } catch {
      throw new PlaceLookupUnavailableError();
    }
  };

  const remember = (found: readonly PixabayHit[]): readonly PixabayHit[] => {
    for (const hit of found) hits.set(String(hit.id), hit);
    return found;
  };

  return {
    async search(query) {
      const cacheKey = placeQueryKey(query);
      const cached = searches.get(cacheKey);
      if (cached !== undefined) return cached;
      const base = {
        q: query,
        image_type: "photo",
        orientation: "horizontal",
        safesearch: "true",
        per_page: String(PIXABAY_SEARCH_LIMIT),
      };
      // Portuguese first; English when that finds nothing (place and hotel names are often better known in English).
      let found = pixabayHitsFrom(await call({ ...base, lang: "pt" }), PIXABAY_SEARCH_LIMIT);
      if (found.length === 0) {
        found = pixabayHitsFrom(await call({ ...base, lang: "en" }), PIXABAY_SEARCH_LIMIT);
      }
      searches.set(cacheKey, remember(found));
      return found;
    },

    async hit(pixabayId) {
      const cached = hits.get(String(pixabayId));
      if (cached !== undefined) return cached;
      const answer = pixabayHitsFrom(
        await call({ id: String(pixabayId), image_type: "photo" }),
        PIXABAY_SEARCH_LIMIT,
      );
      return remember(answer).find((entry) => entry.id === pixabayId) ?? null;
    },

    async download(url, maxBytes) {
      if (!isAllowedPixabayHost(url)) throw new PlaceLookupUnavailableError();
      await apiPace();
      try {
        return await http.getBytes(url, maxBytes);
      } catch {
        throw new PlaceLookupUnavailableError();
      }
    },
  };
};

/** The import source over the shared client: the photo is resolved again from its id, never from a client URL. */
export const createPixabayImageSource = (client: PixabayClient): PixabayImageSource => ({
  async resolve(pixabayId) {
    const hit = await client.hit(pixabayId);
    return hit === null
      ? null
      : { downloadUrl: hit.largeUrl, attribution: pixabayAttribution(hit) };
  },
  download: (url, maxBytes) => client.download(url, maxBytes),
});

export interface StaffPixabayOperations {
  /** Throws PixabayNotConfiguredError or PlaceLookupUnavailableError. */
  searchPhotos(
    cookieHeader: unknown,
    input: { readonly q: unknown },
  ): Promise<readonly PixabayPhoto[]>;
  /** The web-format thumbnail of a found photo, fetched here. Throws PixabayImportRefusedError for an unknown id. */
  readThumb(cookieHeader: unknown, input: { readonly id: unknown }): Promise<PhotoThumb>;
}

export const createStaffPixabayOperations = (
  dependencies: Pick<
    StaffPlaceOperationsDependencies,
    "authorizationRepository" | "sessionResolver" | "nowEpochMs"
  > & { readonly client: PixabayClient; readonly clock: PlaceLookupClock },
): StaffPixabayOperations => {
  const thumbs = createCache<PhotoThumb>(
    PLACE_CACHE_TTL_MS,
    PHOTO_THUMB_CACHE_MAX_ENTRIES,
    dependencies.clock,
  );
  const authorize = (cookieHeader: unknown) =>
    authorizeOperation(dependencies, cookieHeader, null, QUOTE_PERMISSION_REQUIREMENTS.VIEW);
  return {
    async searchPhotos(cookieHeader, input) {
      await authorize(cookieHeader);
      const query = normalizePlaceQuery(input.q);
      // Pixabay accepts at most 100 characters in a query.
      if (query.length > PIXABAY_QUERY_MAX_LENGTH) {
        throw new InputValidationError("Pixabay query is too long");
      }
      const found = await dependencies.client.search(query);
      return found.map(photoOfHit);
    },

    async readThumb(cookieHeader, input) {
      await authorize(cookieHeader);
      const id = normalizePixabayId(input.id);
      const cached = thumbs.get(String(id));
      if (cached !== undefined) return cached;
      const hit = await dependencies.client.hit(id);
      if (hit === null) throw new PixabayImportRefusedError();
      const bytes = await dependencies.client.download(hit.thumbUrl, PIXABAY_THUMB_MAX_BYTES);
      // The type comes from the bytes themselves; anything that is not a JPEG, PNG or WebP is dropped.
      const mime = sniffQuoteImageMime(bytes);
      if (mime === null) throw new PlaceLookupUnavailableError();
      const thumb: PhotoThumb = { bytes, mime };
      thumbs.set(String(id), thumb);
      return thumb;
    },
  };
};
