// Place lookups for staff: hotels and places from OpenStreetMap (Nominatim) and free photos from Wikimedia
// Commons. Only the typed query ever leaves the server. This file holds the rules: what a query may be, how an
// upstream answer is read (anything unexpected is dropped, never passed through), which licences are free and
// which pictures may be imported. No I/O here.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import {
  hasControlCharacter,
  httpsUrlOrNull,
  isNonEmptyObject,
  text,
  within,
} from "./upstream-values.js";

// Commons parsing lives in commons-files.ts; re-exported so importers keep using this module.
export { httpsUrlOrNull, isNonEmptyObject, stripHtml } from "./upstream-values.js";
export * from "./commons-files.js";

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

/** Raised when a Commons title is unknown or not a free picture; the route answers 422. */
export class CommonsImportRefusedError extends Error {
  readonly code = "COMMONS_NOT_IMPORTABLE" as const;

  constructor() {
    super("COMMONS_NOT_IMPORTABLE");
    this.name = "CommonsImportRefusedError";
  }
}

const LODGING_TOURISM_TYPES: ReadonlySet<string> = new Set([
  "hotel",
  "guest_house",
  "hostel",
  "apartment",
  "motel",
  "resort",
]);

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

/** jsonv2 names the key `category`; the older format called it `class`. Both are read. */
const nominatimClass = (record: Record<string, unknown>): unknown =>
  record["category"] ?? record["class"] ?? "";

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
    category: `${String(nominatimClass(raw))}=${String(raw["type"] ?? "")}`.slice(0, 120),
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
      if (!isLodgingTag(nominatimClass(record), record["type"], extratags)) continue;
    }
    const place = placeFromNominatim(entry);
    if (place !== null) places.push(place);
  }
  return places;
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

const PHOTON_OSM_TYPES: Readonly<Record<string, "node" | "way" | "relation">> = {
  N: "node",
  W: "way",
  R: "relation",
};

const isPhotonLodging = (key: unknown, value: unknown): boolean =>
  typeof value === "string" &&
  ((key === "tourism" && LODGING_TOURISM_TYPES.has(value)) ||
    (key === "leisure" && value === "resort"));

/** One Photon (GeoJSON) feature as a place: names, address and coordinates; no stars or website (see details). */
export const placeFromPhoton = (raw: unknown): PlaceHit | null => {
  if (!isNonEmptyObject(raw) || !isNonEmptyObject(raw["properties"])) return null;
  const properties = raw["properties"];
  const geometry = isNonEmptyObject(raw["geometry"]) ? raw["geometry"] : {};
  const osmType = PHOTON_OSM_TYPES[String(properties["osm_type"])];
  const idText = String(properties["osm_id"] ?? "");
  if (osmType === undefined || !/^\d{1,19}$/u.test(idText)) return null;
  const coordinates = Array.isArray(geometry["coordinates"]) ? geometry["coordinates"] : [];
  const lon = Number(coordinates[0]);
  const lat = Number(coordinates[1]);
  const name = text(properties["name"], 200);
  if (name === null || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const countryCode =
    typeof properties["countrycode"] === "string" &&
    /^[a-zA-Z]{2}$/u.test(properties["countrycode"])
      ? properties["countrycode"].toUpperCase()
      : null;
  const osmId = `${osmType}/${idText}`;
  return validPlaceOrNull({
    osmId,
    name,
    category:
      `${String(properties["osm_key"] ?? "")}=${String(properties["osm_value"] ?? "")}`.slice(
        0,
        120,
      ),
    stars: null,
    address: formattedAddress({
      road: properties["street"],
      house_number: properties["housenumber"],
      postcode: properties["postcode"],
      city: properties["city"],
    }),
    city: text(properties["city"], 120),
    country: countryCode,
    lat,
    lon,
    website: null,
    mapUrl: `https://www.openstreetmap.org/${osmId}`,
  });
};

/** Photon answer to hotels: lodging only, no duplicates (by OSM id), capped at `limit`. */
export const hotelsFromPhoton = (raw: unknown, limit: number): PlaceHit[] => {
  const features = isNonEmptyObject(raw) && Array.isArray(raw["features"]) ? raw["features"] : [];
  const seen = new Set<string>();
  const places: PlaceHit[] = [];
  for (const feature of features) {
    if (places.length >= limit) break;
    const properties =
      isNonEmptyObject(feature) && isNonEmptyObject(feature["properties"])
        ? feature["properties"]
        : {};
    if (!isPhotonLodging(properties["osm_key"], properties["osm_value"])) continue;
    const place = placeFromPhoton(feature);
    if (place === null || seen.has(place.osmId)) continue;
    seen.add(place.osmId);
    places.push(place);
  }
  return places;
};

/** The OSM id of a place as a Nominatim lookup id ("node/12" gives "N12"), or null when it is not one. */
export const nominatimLookupId = (osmId: unknown): string | null => {
  const match = typeof osmId === "string" ? /^(node|way|relation)\/(\d{1,19})$/u.exec(osmId) : null;
  return match === null
    ? null
    : `${(match[1] as string).charAt(0).toUpperCase()}${match[2] as string}`;
};

/** What a Nominatim lookup adds to a Photon hit: stars and website, each null when absent or invalid. */
export interface PlaceDetails {
  readonly stars: number | null;
  readonly website: string | null;
}

export const placeDetailsFromLookup = (raw: unknown, osmId: string): PlaceDetails => {
  const place = Array.isArray(raw) ? placeFromNominatim(raw[0]) : null;
  return place !== null && place.osmId === osmId
    ? { stars: place.stars, website: place.website }
    : { stars: null, website: null };
};
