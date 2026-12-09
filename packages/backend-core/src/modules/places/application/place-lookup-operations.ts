// Staff place lookups: OpenStreetMap places and Wikimedia Commons photos. Permission quote.view is checked
// before anything goes out. Upstream calls go through an injected HTTP port (no network in tests), are paced
// (one request at a time, at least 1 s apart for Nominatim and 200 ms for Commons), cached in memory for 24 h
// and never leak upstream text: any failure is PlaceLookupUnavailableError.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { QUOTE_PERMISSION_REQUIREMENTS } from "../../quotes/application/staff-quote-operations.js";
import { sniffQuoteImageMime } from "../../quotes/domain/quote-image.js";
import {
  PHOTO_SEARCH_LIMIT,
  PLACE_SEARCH_LIMIT,
  PlaceLookupUnavailableError,
  commonsImageFileFrom,
  isAllowedPhotoHost,
  isNonEmptyObject,
  normalizeCommonsFileTitle,
  normalizePlaceQuery,
  CommonsImportRefusedError,
  parsePlaceKind,
  photosFromCommons,
  placeQueryKey,
  placesFromNominatim,
  hotelsFromPhoton,
  nominatimLookupId,
  placeDetailsFromLookup,
  type PlaceDetails,
  type PlaceHit,
  type CommonsImageFile,
  type PlaceKind,
  type PlacePhoto,
} from "../domain/place-lookup.js";

/** The import side of Commons: the file behind a title, and its bytes. Used by the quote picture import. */
export interface CommonsImageSource {
  /** Null when the title is unknown or not a free picture (the caller answers CommonsImportRefusedError). */
  resolve(fileTitle: string): Promise<CommonsImageFile | null>;
  /** Only the Wikimedia upload host is ever fetched; anything else is PlaceLookupUnavailableError. */
  download(url: string, maxBytes: number): Promise<Uint8Array>;
}

export const NOMINATIM_ORIGIN = "https://nominatim.openstreetmap.org";
export const PHOTON_ORIGIN = "https://photon.komoot.io";
export const PHOTON_MIN_INTERVAL_MS = 500;
export const COMMONS_ORIGIN = "https://commons.wikimedia.org";
export const NOMINATIM_MIN_INTERVAL_MS = 1_000;
export const COMMONS_MIN_INTERVAL_MS = 200;
export const PLACE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const PLACE_CACHE_MAX_ENTRIES = 500;
export const PLACE_LOOKUP_TIMEOUT_MS = 8_000;
export const PHOTO_THUMB_WIDTH = 640;
/** A 640 px thumbnail is far below this; anything larger is refused while it streams (so the cache stays ~50 MB). */
export const PHOTO_THUMB_MAX_BYTES = 256 * 1024;
export const PHOTO_THUMB_CACHE_MAX_ENTRIES = 200;

/** A picture the staff browser may show: bytes already checked, served from this server. */
export interface PhotoThumb {
  readonly bytes: Uint8Array;
  readonly mime: "image/jpeg" | "image/png" | "image/webp";
}

/** The only outbound call the lookups make: a GET that returns parsed JSON. Implemented with fetch in admin-api. */
export interface PlaceHttpClient {
  getJson(url: string, headers: Readonly<Record<string, string>>): Promise<unknown>;
  /** Raw bytes of a picture, at most `maxBytes` (the client refuses anything larger). */
  getBytes(url: string, maxBytes: number): Promise<Uint8Array>;
}

export interface PlaceLookupClock {
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
}

export interface StaffPlaceOperationsDependencies extends StaffAuthorizationDependencies {
  readonly http: PlaceHttpClient;
  /** `TravelOS/<release> (internal travel agency tool)`: no person names, no e-mail. */
  readonly userAgent: string;
  /** Injected so the pacing is testable; admin-api passes the real clock. */
  readonly clock: PlaceLookupClock;
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  /** One pacer for every request to commons.wikimedia.org / upload.wikimedia.org (see createCommonsPacer). */
  readonly commonsPace?: () => Promise<void>;
}

export interface StaffPlaceOperations {
  searchPlaces(
    cookieHeader: unknown,
    input: { readonly q: unknown; readonly kind?: unknown },
  ): Promise<readonly PlaceHit[]>;
  /**
   * Stars and website of a place chosen from a hotel search (Photon has neither), from a Nominatim lookup.
   * Best effort: when the lookup fails the answer is empty (nulls), never an error.
   */
  placeDetails(cookieHeader: unknown, input: { readonly osmId: unknown }): Promise<PlaceDetails>;
  searchPhotos(
    cookieHeader: unknown,
    input: { readonly q: unknown },
  ): Promise<readonly PlacePhoto[]>;
  /**
   * The thumbnail of a free Commons file, fetched here so the browser never calls a third party. Throws
   * CommonsImportRefusedError for an unknown or not free title.
   */
  readPhotoThumb(
    cookieHeader: unknown,
    input: { readonly fileTitle: unknown },
  ): Promise<PhotoThumb>;
}

/** Serial pacing: each call reserves the next slot before it waits, so concurrent callers queue in order. */
export const createPacer = (
  minIntervalMs: number,
  clock: PlaceLookupClock,
): (() => Promise<void>) => {
  let nextSlot = 0;
  return async () => {
    const start = Math.max(clock.now(), nextSlot);
    nextSlot = start + minIntervalMs;
    const wait = start - clock.now();
    if (wait > 0) await clock.sleep(wait);
  };
};

/** The one pacer shared by the Commons search, the import and the thumbnails (they hit the same servers). */
export const createCommonsPacer = (clock: PlaceLookupClock): (() => Promise<void>) =>
  createPacer(COMMONS_MIN_INTERVAL_MS, clock);

export const createCache = <T>(ttlMs: number, maxEntries: number, clock: PlaceLookupClock) => {
  const entries = new Map<string, { readonly value: T; readonly expiresAt: number }>();
  return {
    get(key: string): T | undefined {
      const entry = entries.get(key);
      if (entry === undefined) return undefined;
      if (entry.expiresAt <= clock.now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key: string, value: T): void {
      entries.delete(key);
      entries.set(key, { value, expiresAt: clock.now() + ttlMs });
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
  };
};

/** An https URL from an origin, a path and query parameters (values are encoded; nothing else is added). */
export const buildUrl = (
  origin: string,
  path: string,
  params: Readonly<Record<string, string>>,
): string =>
  `${origin}${path}?${Object.entries(params)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&")}`;

/** The Commons import source; pass the same `commonsPace` as the search so they share one rhythm. */
export const createCommonsImageSource = (dependencies: {
  readonly http: PlaceHttpClient;
  readonly userAgent: string;
  readonly clock: PlaceLookupClock;
  readonly commonsPace?: () => Promise<void>;
}): CommonsImageSource => {
  const pace = dependencies.commonsPace ?? createCommonsPacer(dependencies.clock);
  return {
    async resolve(fileTitle) {
      const url = buildUrl(COMMONS_ORIGIN, "/w/api.php", {
        action: "query",
        format: "json",
        titles: fileTitle,
        prop: "imageinfo",
        iiprop: "url|extmetadata|mime|size",
        iiurlwidth: "1600",
      });
      await pace();
      let raw: unknown;
      try {
        raw = await dependencies.http.getJson(url, {
          "user-agent": dependencies.userAgent,
          accept: "application/json",
        });
      } catch {
        throw new PlaceLookupUnavailableError();
      }
      if (!isNonEmptyObject(raw) || raw["error"] !== undefined) {
        throw new PlaceLookupUnavailableError();
      }
      return commonsImageFileFrom(raw, fileTitle);
    },
    async download(url, maxBytes) {
      if (!isAllowedPhotoHost(url)) throw new PlaceLookupUnavailableError();
      await pace();
      try {
        return await dependencies.http.getBytes(url, maxBytes);
      } catch {
        throw new PlaceLookupUnavailableError();
      }
    },
  };
};

/** Photon hotel search: lodging tags only (hotel, guest house, apartment, hostel, motel, resort). */
const photonUrl = (query: string): string =>
  `${PHOTON_ORIGIN}/api/?${[
    ["q", query],
    ["limit", String(PLACE_SEARCH_LIMIT)],
    ["osm_tag", "tourism:hotel"],
    ["osm_tag", "tourism:guest_house"],
    ["osm_tag", "tourism:apartment"],
    ["osm_tag", "tourism:hostel"],
    ["osm_tag", "tourism:motel"],
    ["osm_tag", "leisure:resort"],
  ]
    .map(
      ([key, value]) =>
        `${encodeURIComponent(key as string)}=${encodeURIComponent(value as string)}`,
    )
    .join("&")}`;

export const createStaffPlaceOperations = (
  dependencies: StaffPlaceOperationsDependencies,
): StaffPlaceOperations => {
  const clock = dependencies.clock;
  const nominatimPace = createPacer(NOMINATIM_MIN_INTERVAL_MS, clock);
  const photonPace = createPacer(PHOTON_MIN_INTERVAL_MS, clock);
  const commonsPace = dependencies.commonsPace ?? createCommonsPacer(clock);
  const cacheTtl = dependencies.cacheTtlMs ?? PLACE_CACHE_TTL_MS;
  const cacheMax = dependencies.cacheMaxEntries ?? PLACE_CACHE_MAX_ENTRIES;
  const placeCache = createCache<readonly PlaceHit[]>(cacheTtl, cacheMax, clock);
  const detailsCache = createCache<PlaceDetails>(cacheTtl, cacheMax, clock);
  const photoCache = createCache<readonly PlacePhoto[]>(cacheTtl, cacheMax, clock);
  const thumbCache = createCache<PhotoThumb>(cacheTtl, PHOTO_THUMB_CACHE_MAX_ENTRIES, clock);
  const headers = { "user-agent": dependencies.userAgent, accept: "application/json" };

  const fetchJson = async (pace: () => Promise<void>, url: string): Promise<unknown> => {
    await pace();
    try {
      return await dependencies.http.getJson(url, headers);
    } catch {
      throw new PlaceLookupUnavailableError();
    }
  };

  const authorize = (cookieHeader: unknown) =>
    authorizeOperation(dependencies, cookieHeader, null, QUOTE_PERMISSION_REQUIREMENTS.VIEW);

  return {
    async searchPlaces(cookieHeader, input) {
      await authorize(cookieHeader);
      const kind: PlaceKind = parsePlaceKind(input.kind);
      const query = normalizePlaceQuery(input.q);
      const key = `${kind}|${placeQueryKey(query)}`;
      const cached = placeCache.get(key);
      if (cached !== undefined) return cached;

      let places: PlaceHit[] = [];
      if (kind === "hotel") {
        // Photon (same OSM data, fuzzy on names) first; Nominatim only when it finds nothing or is down.
        try {
          places = hotelsFromPhoton(
            await fetchJson(photonPace, photonUrl(query)),
            PLACE_SEARCH_LIMIT,
          );
        } catch (error) {
          if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        }
      }
      if (places.length === 0) {
        const url = buildUrl(NOMINATIM_ORIGIN, "/search", {
          format: "jsonv2",
          addressdetails: "1",
          extratags: "1",
          namedetails: "1",
          limit: String(PLACE_SEARCH_LIMIT),
          "accept-language": "pt-PT",
          q: query,
          ...(kind === "hotel" ? { layer: "poi" } : {}),
        });
        const raw = await fetchJson(nominatimPace, url);
        if (!Array.isArray(raw)) throw new PlaceLookupUnavailableError();
        places = placesFromNominatim(raw, kind, PLACE_SEARCH_LIMIT);
      }
      placeCache.set(key, places);
      return places;
    },

    async placeDetails(cookieHeader, input) {
      await authorize(cookieHeader);
      const lookupId = nominatimLookupId(input.osmId);
      if (lookupId === null) throw new InputValidationError("Place id is invalid");
      const osmId = String(input.osmId);
      const cached = detailsCache.get(osmId);
      if (cached !== undefined) return cached;
      try {
        const raw = await fetchJson(
          nominatimPace,
          buildUrl(NOMINATIM_ORIGIN, "/lookup", {
            format: "jsonv2",
            extratags: "1",
            addressdetails: "1",
            osm_ids: lookupId,
          }),
        );
        const details = placeDetailsFromLookup(raw, osmId);
        detailsCache.set(osmId, details);
        return details;
      } catch (error) {
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        return { stars: null, website: null };
      }
    },

    async searchPhotos(cookieHeader, input) {
      await authorize(cookieHeader);
      const query = normalizePlaceQuery(input.q);
      const key = placeQueryKey(query);
      const cached = photoCache.get(key);
      if (cached !== undefined) return cached;

      const url = buildUrl(COMMONS_ORIGIN, "/w/api.php", {
        action: "query",
        format: "json",
        generator: "search",
        gsrnamespace: "6",
        gsrsearch: `${query} filetype:bitmap`,
        gsrlimit: String(PHOTO_SEARCH_LIMIT),
        prop: "imageinfo",
        iiprop: "url|extmetadata|mime|size",
        iiurlwidth: "640",
      });
      const raw = await fetchJson(commonsPace, url);
      if (!isNonEmptyObject(raw) || raw["error"] !== undefined)
        throw new PlaceLookupUnavailableError();
      const photos = photosFromCommons(raw, PHOTO_SEARCH_LIMIT);
      photoCache.set(key, photos);
      return photos;
    },

    async readPhotoThumb(cookieHeader, input) {
      await authorize(cookieHeader);
      const title = normalizeCommonsFileTitle(input.fileTitle);
      const cached = thumbCache.get(title);
      if (cached !== undefined) return cached;
      // The title is resolved again here (free licence, upload host), never a URL from the client.
      const raw = await fetchJson(
        commonsPace,
        buildUrl(COMMONS_ORIGIN, "/w/api.php", {
          action: "query",
          format: "json",
          titles: title,
          prop: "imageinfo",
          iiprop: "url|extmetadata|mime|size",
          iiurlwidth: String(PHOTO_THUMB_WIDTH),
        }),
      );
      if (!isNonEmptyObject(raw) || raw["error"] !== undefined) {
        throw new PlaceLookupUnavailableError();
      }
      const file = commonsImageFileFrom(raw, title);
      if (file === null || !isAllowedPhotoHost(file.downloadUrl)) {
        throw new CommonsImportRefusedError();
      }
      await commonsPace();
      let bytes: Uint8Array;
      try {
        bytes = await dependencies.http.getBytes(file.downloadUrl, PHOTO_THUMB_MAX_BYTES);
      } catch {
        throw new PlaceLookupUnavailableError();
      }
      // The type comes from the bytes themselves; anything that is not a JPEG, PNG or WebP is dropped.
      const mime = bytes.length > PHOTO_THUMB_MAX_BYTES ? null : sniffQuoteImageMime(bytes);
      if (mime === null) throw new PlaceLookupUnavailableError();
      const thumb: PhotoThumb = { bytes, mime };
      thumbCache.set(title, thumb);
      return thumb;
    },
  };
};
