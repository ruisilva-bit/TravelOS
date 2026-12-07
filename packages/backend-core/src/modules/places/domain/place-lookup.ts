// Place lookups for staff: hotels and places from OpenStreetMap (Nominatim) and free photos from Wikimedia
// Commons. Only the typed query ever leaves the server. This file holds the rules: what a query may be, how an
// upstream answer is read (anything unexpected is dropped, never passed through), which licences are free and
// which pictures may be imported. No I/O here.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image-record.js";

export const PLACE_QUERY_MIN_LENGTH = 3;
export const PLACE_QUERY_MAX_LENGTH = 120;
export const PLACE_SEARCH_LIMIT = 8;
export const PHOTO_SEARCH_LIMIT = 12;
export const PLACE_KINDS = ["hotel", "place"] as const;
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** Raised for any upstream failure; the route answers 502 LOOKUP_UNAVAILABLE and never shows upstream text. */
export class PlaceLookupUnavailableError extends Error {
  readonly code = "LOOKUP_UNAVAILABLE" as const;

  constructor() {
    super("LOOKUP_UNAVAILABLE");
    this.name = "PlaceLookupUnavailableError";
  }
}

export interface PlaceHit {
  readonly osmId: string;
  readonly name: string;
  readonly category: string;
  readonly stars: number | null;
  readonly address: string | null;
  readonly city: string | null;
  readonly country: string | null;
  readonly lat: number;
  readonly lon: number;
  readonly website: string | null;
  readonly mapUrl: string;
}

export interface PlacePhoto {
  readonly fileTitle: string;
  readonly thumbUrl: string;
  readonly fullUrl: string;
  readonly width: number;
  readonly height: number;
  readonly mime: "image/jpeg" | "image/png" | "image/webp";
  readonly author: string | null;
  readonly licence: string;
  readonly licenceUrl: string | null;
  readonly sourceUrl: string | null;
}

/** A Commons file resolved for import: the 1600 px copy to download and the credits to keep. */
export interface CommonsImageFile {
  readonly fileTitle: string;
  readonly downloadUrl: string;
  readonly mime: PlacePhoto["mime"];
  readonly width: number;
  readonly height: number;
  readonly attribution: QuoteImageAttribution;
}

/** Raised when a Commons title is unknown or not a free picture; the route answers 422. */
export class CommonsImportRefusedError extends Error {
  readonly code = "COMMONS_NOT_IMPORTABLE" as const;

  constructor() {
    super("COMMONS_NOT_IMPORTABLE");
    this.name = "CommonsImportRefusedError";
  }
}

/** True for any control character (C0 range and DEL): such text is never sent upstream. */
const hasControlCharacter = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });
const LODGING_TOURISM_TYPES: ReadonlySet<string> = new Set([
  "hotel",
  "guest_house",
  "hostel",
  "apartment",
  "motel",
  "resort",
]);
const ALLOWED_PHOTO_MIMES: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/webp"]);
/** CC0, public domain and CC BY / CC BY-SA (any version). Non-commercial and no-derivatives licences are refused. */
const FREE_LICENCE =
  /^(?:CC0(?: 1\.0)?|Public domain|CC BY(?:-SA)?(?: \d\.\d)?(?: (?:Unported|International))?)$/iu;

export const isNonEmptyObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Trims, collapses spaces and checks the length. Throws InputValidationError (a 400) otherwise. */
export const normalizePlaceQuery = (raw: unknown): string => {
  if (typeof raw !== "string" || hasControlCharacter(raw)) {
    throw new InputValidationError("Place query is invalid");
  }
  const text = raw.trim().replace(/\s+/gu, " ");
  if (text.length < PLACE_QUERY_MIN_LENGTH || text.length > PLACE_QUERY_MAX_LENGTH) {
    throw new InputValidationError(
      `Place query must have ${PLACE_QUERY_MIN_LENGTH} to ${PLACE_QUERY_MAX_LENGTH} characters`,
    );
  }
  return text;
};

/** Cache key: case and accents do not make a different query. */
export const placeQueryKey = (query: string): string =>
  query.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const parsePlaceKind = (raw: unknown): PlaceKind => {
  if (raw === undefined) return "place";
  if (typeof raw === "string" && (PLACE_KINDS as readonly string[]).includes(raw)) {
    return raw as PlaceKind;
  }
  throw new InputValidationError("Place kind must be hotel or place");
};

const text = (value: unknown, maximum: number): string | null => {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/gu, " ").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, maximum);
};

const HTTPS_URL_PATTERN =
  /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?(?:[/?#][^\s<>"]*)?$/iu;

/** Only an https address without user details survives; anything else (http, javascript:, junk) becomes null. */
export const httpsUrlOrNull = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 1000) return null;
  const trimmed = value.trim();
  return HTTPS_URL_PATTERN.test(trimmed) ? trimmed : null;
};

/** Plain text from an HTML fragment (Commons metadata): tags removed, the common entities decoded. */
export const stripHtml = (value: unknown, maximum = 200): string | null => {
  if (typeof value !== "string") return null;
  const plain = value
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#0*39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length === 0 ? null : plain.slice(0, maximum);
};

export const isFreeLicence = (name: string): boolean => FREE_LICENCE.test(name.trim());

const isLodgingTag = (klass: unknown, type: unknown, extratags: Record<string, unknown>): boolean =>
  (klass === "tourism" && typeof type === "string" && LODGING_TOURISM_TYPES.has(type)) ||
  (typeof extratags["tourism"] === "string" && LODGING_TOURISM_TYPES.has(extratags["tourism"]));

const formattedAddress = (address: Record<string, unknown>): string | null => {
  const road = text(address["road"], 120);
  const house = text(address["house_number"], 20);
  const street = road === null ? null : house === null ? road : `${road} ${house}`;
  const city = cityOf(address);
  const postcode = text(address["postcode"], 20);
  const cityLine = [postcode, city].filter((part): part is string => part !== null).join(" ");
  const line = [street, cityLine.length === 0 ? null : cityLine].filter(
    (part): part is string => part !== null,
  );
  return line.length === 0 ? null : line.join(", ");
};

const cityOf = (address: Record<string, unknown>): string | null =>
  text(address["city"], 120) ??
  text(address["town"], 120) ??
  text(address["village"], 120) ??
  text(address["municipality"], 120);

const within = (value: string | null, maximum: number): boolean =>
  value === null || value.length <= maximum;

/** The last check of a place before it leaves the domain: one odd record is dropped, never passed on. */
const validPlaceOrNull = (place: PlaceHit): PlaceHit | null =>
  place.name.length >= 1 &&
  place.name.length <= 200 &&
  place.category.length <= 120 &&
  within(place.address, 300) &&
  within(place.city, 120) &&
  within(place.website, 1000) &&
  place.mapUrl.length <= 1000 &&
  (place.stars === null || (Number.isInteger(place.stars) && place.stars >= 1 && place.stars <= 7))
    ? place
    : null;

/** One Nominatim result as a place, or null when it has no name or no usable coordinates. */
export const placeFromNominatim = (raw: unknown): PlaceHit | null => {
  if (!isNonEmptyObject(raw)) return null;
  const osmType = raw["osm_type"];
  const osmNumber = raw["osm_id"];
  if (osmType !== "node" && osmType !== "way" && osmType !== "relation") return null;
  if (!(typeof osmNumber === "number" || typeof osmNumber === "string")) return null;
  const idText = String(osmNumber);
  if (!/^\d{1,19}$/u.test(idText)) return null;

  const namedetails = isNonEmptyObject(raw["namedetails"]) ? raw["namedetails"] : {};
  const name = text(namedetails["name"], 200) ?? text(raw["name"], 200);
  const lat = Number(raw["lat"]);
  const lon = Number(raw["lon"]);
  if (name === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;

  const extratags = isNonEmptyObject(raw["extratags"]) ? raw["extratags"] : {};
  const address = isNonEmptyObject(raw["address"]) ? raw["address"] : {};
  const starsText = typeof extratags["stars"] === "string" ? extratags["stars"].trim() : "";
  const starsValue = /^[1-7]$/u.test(starsText) ? Number(starsText) : null;
  const countryCode =
    typeof address["country_code"] === "string" && /^[a-zA-Z]{2}$/u.test(address["country_code"])
      ? address["country_code"].toUpperCase()
      : null;
  const osmId = `${osmType}/${idText}`;

  return validPlaceOrNull({
    osmId,
    name,
    category: `${String(raw["class"] ?? "")}=${String(raw["type"] ?? "")}`.slice(0, 120),
    stars: starsValue,
    address: formattedAddress(address),
    city: cityOf(address),
    country: countryCode,
    lat,
    lon,
    website: httpsUrlOrNull(extratags["website"] ?? extratags["contact:website"]),
    mapUrl: `https://www.openstreetmap.org/${osmId}`,
  });
};

/** Nominatim answer to places. kind=hotel keeps only lodging; the list is capped at 8. */
export const placesFromNominatim = (raw: unknown, kind: PlaceKind, limit: number): PlaceHit[] => {
  if (!Array.isArray(raw)) return [];
  const places: PlaceHit[] = [];
  for (const entry of raw) {
    if (places.length >= limit) break;
    if (kind === "hotel") {
      const record = isNonEmptyObject(entry) ? entry : {};
      const extratags = isNonEmptyObject(record["extratags"]) ? record["extratags"] : {};
      if (!isLodgingTag(record["class"], record["type"], extratags)) continue;
    }
    const place = placeFromNominatim(entry);
    if (place !== null) places.push(place);
  }
  return places;
};

const isPlausibleFileTitle = (title: string): boolean =>
  title.length >= 6 && title.length <= 240 && title === title.trim() && !hasControlCharacter(title);

interface CommonsPage {
  readonly index: number;
  readonly title: string;
  readonly info: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
}

/** The pages of a Commons API answer, in their order (the search order when there is one). */
export const commonsPagesFrom = (raw: unknown): CommonsPage[] => {
  if (!isNonEmptyObject(raw) || raw["error"] !== undefined) return [];
  const query = isNonEmptyObject(raw["query"]) ? raw["query"] : {};
  const pages = isNonEmptyObject(query["pages"]) ? Object.values(query["pages"]) : [];
  const result: CommonsPage[] = [];
  for (const page of pages) {
    if (!isNonEmptyObject(page) || typeof page["title"] !== "string") continue;
    // A title the strict contract could not carry (too long or padded) drops the file, not the whole search.
    if (!isPlausibleFileTitle(page["title"])) continue;
    const imageinfo = Array.isArray(page["imageinfo"]) ? page["imageinfo"][0] : undefined;
    if (!isNonEmptyObject(imageinfo)) continue;
    const metadata = isNonEmptyObject(imageinfo["extmetadata"]) ? imageinfo["extmetadata"] : {};
    result.push({
      index: typeof page["index"] === "number" ? page["index"] : 0,
      title: page["title"],
      info: imageinfo,
      metadata,
    });
  }
  return result.sort((left, right) => left.index - right.index);
};

const metadataValue = (metadata: Record<string, unknown>, key: string): unknown => {
  const entry = metadata[key];
  return isNonEmptyObject(entry) ? entry["value"] : undefined;
};

/** The licence and credits of a Commons file, or null when it is not free. */
export const attributionFromCommons = (page: {
  readonly info: Record<string, unknown>;
  readonly metadata: Record<string, unknown>;
}): QuoteImageAttribution | null => {
  const licenceValue = metadataValue(page.metadata, "LicenseShortName");
  const licence = text(licenceValue, 80);
  if (licence === null || !isFreeLicence(licence)) return null;
  return {
    author: stripHtml(metadataValue(page.metadata, "Artist")),
    licence,
    licenceUrl: httpsUrlOrNull(metadataValue(page.metadata, "LicenseUrl")),
    sourceUrl: httpsUrlOrNull(page.info["descriptionurl"]),
  };
};

/** Only the Wikimedia upload host, over https, with no port: the one place an imported picture may come from. */
export const isAllowedPhotoHost = (url: string): boolean =>
  url.startsWith("https://upload.wikimedia.org/");

/** A search hit for the picker: a free JPEG, PNG or WebP on the Wikimedia upload host. */
export const photoFromCommons = (page: CommonsPage): PlacePhoto | null => {
  if (!page.title.startsWith("File:")) return null;
  const mime = page.info["mime"];
  if (typeof mime !== "string" || !ALLOWED_PHOTO_MIMES.has(mime)) return null;
  const attribution = attributionFromCommons(page);
  if (attribution === null) return null;
  const thumbUrl = httpsUrlOrNull(page.info["thumburl"] ?? page.info["url"]);
  const fullUrl = httpsUrlOrNull(page.info["url"]);
  if (thumbUrl === null || fullUrl === null) return null;
  if (!isAllowedPhotoHost(thumbUrl) || !isAllowedPhotoHost(fullUrl)) return null;
  const width = page.info["width"];
  const height = page.info["height"];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if ((width as number) < 1 || (height as number) < 1) return null;
  return validPhotoOrNull({
    fileTitle: page.title,
    thumbUrl,
    fullUrl,
    width: width as number,
    height: height as number,
    mime: mime as PlacePhoto["mime"],
    author: attribution.author,
    licence: attribution.licence,
    licenceUrl: attribution.licenceUrl,
    sourceUrl: attribution.sourceUrl,
  });
};

const validPhotoOrNull = (photo: PlacePhoto): PlacePhoto | null =>
  isPlausibleFileTitle(photo.fileTitle) &&
  photo.licence.length >= 1 &&
  photo.licence.length <= 80 &&
  within(photo.author, 200) &&
  photo.thumbUrl.length <= 1000 &&
  photo.fullUrl.length <= 1000 &&
  within(photo.licenceUrl, 1000) &&
  within(photo.sourceUrl, 1000)
    ? photo
    : null;

export const photosFromCommons = (raw: unknown, limit: number): PlacePhoto[] =>
  commonsPagesFrom(raw)
    .map(photoFromCommons)
    .filter((photo): photo is PlacePhoto => photo !== null)
    .slice(0, limit);

/**
 * The import view of an answer to `titles=<file>`: the page of that title when it is a free JPEG, PNG or WebP on
 * the upload host, with its 1600 px copy (the original when smaller). Null otherwise.
 */
export const commonsImageFileFrom = (raw: unknown, fileTitle: string): CommonsImageFile | null => {
  const page = commonsPagesFrom(raw).find((entry) => entry.title === fileTitle);
  if (page === undefined) return null;
  const mime = page.info["mime"];
  if (typeof mime !== "string" || !ALLOWED_PHOTO_MIMES.has(mime)) return null;
  const attribution = attributionFromCommons(page);
  if (attribution === null) return null;
  const downloadUrl = httpsUrlOrNull(page.info["thumburl"] ?? page.info["url"]);
  if (downloadUrl === null || !isAllowedPhotoHost(downloadUrl)) return null;
  const width = page.info["width"];
  const height = page.info["height"];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return null;
  if ((width as number) < 1 || (height as number) < 1) return null;
  return {
    fileTitle,
    downloadUrl,
    mime: mime as PlacePhoto["mime"],
    width: width as number,
    height: height as number,
    attribution,
  };
};

/** A file title as Commons names it: "File:" then a name with no control characters. */
export const normalizeCommonsFileTitle = (raw: unknown): string => {
  if (typeof raw !== "string") throw new InputValidationError("Commons file title is invalid");
  const title = raw.trim();
  if (
    !title.startsWith("File:") ||
    title.length < 6 ||
    title.length > 240 ||
    hasControlCharacter(title)
  ) {
    throw new InputValidationError("Commons file title is invalid");
  }
  return title;
};

/** A place the staff chose to keep as an accommodation catalog item (the request body, already checked). */
export interface CatalogPlaceInput {
  readonly name: string;
  readonly city?: string | null | undefined;
  readonly address?: string | null | undefined;
  readonly stars?: number | null | undefined;
  readonly website?: string | null | undefined;
  readonly mapUrl?: string | null | undefined;
}

/**
 * The catalog draft of a place: service = name; description = "<stars>★ · address · city" plus the website and
 * the map link when present (accommodation details have no field for them); details.location = the address,
 * or the city when there is no address.
 */
export const catalogDraftFromPlace = (place: CatalogPlaceInput): Record<string, unknown> => {
  const parts = [
    place.stars === undefined || place.stars === null ? null : `${place.stars}★`,
    place.address ?? null,
    place.city ?? null,
    place.website ?? null,
    place.mapUrl ?? null,
  ].filter((part): part is string => typeof part === "string" && part.length > 0);
  const location = place.address ?? place.city ?? null;
  return {
    category: "ACCOMMODATION",
    service: place.name,
    description: parts.length === 0 ? null : parts.join(" · "),
    details: location === null || location === "" ? null : { location },
  };
};
