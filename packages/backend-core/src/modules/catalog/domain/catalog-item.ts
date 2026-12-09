// Agency service catalog (catalogo): reusable quote lines. Money is bigint minor units; NET, recommended
// and PVP prices and supplier names are INTERNAL_ONLY and never reach customer contracts.
import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  QUOTE_CATEGORIES,
  type QuoteLineCategory,
} from "../../quotes/domain/quote-calculations.js";
import {
  asInteger,
  asOptionalHttps,
  asOptionalIata,
  asOptionalMoney,
  asOptionalText,
  asOptionalTime,
  asText,
  fail,
} from "../../quotes/domain/quote-model.js";

export const CATALOG_SERVICE_MAX_LENGTH = 200;
export const CATALOG_SUPPLIER_MAX_LENGTH = 200;
export const CATALOG_DESCRIPTION_MAX_LENGTH = 2_000;
export const CATALOG_LIST_DEFAULT_LIMIT = 20;
export const CATALOG_LIST_MAXIMUM_LIMIT = 100;
export const CATALOG_SUPPLIER_LIMIT = 20;
export const CATALOG_SEARCH_MAX_LENGTH = 100;

/** Same field names as a quote line's flight and accommodation details. */
export const CATALOG_FLIGHT_DETAIL_KEYS = [
  "fromIata",
  "toIata",
  "departTime",
  "arriveTime",
  "carrier",
  "flightNumber",
  "baggage",
] as const;
export const CATALOG_ACCOMMODATION_DETAIL_KEYS = ["roomType", "boardBasis", "location"] as const;
export const CATALOG_DETAIL_KEYS: readonly string[] = [
  ...CATALOG_FLIGHT_DETAIL_KEYS,
  ...CATALOG_ACCOMMODATION_DETAIL_KEYS,
];

export type CatalogItemDetails = Partial<Record<(typeof CATALOG_DETAIL_KEYS)[number], string>>;

export interface CatalogItemDraft {
  readonly category: QuoteLineCategory;
  readonly service: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly netSupplierMinor: bigint | null;
  readonly recommendedMinor: bigint | null;
  readonly pvpMinor: bigint | null;
  readonly currency: string;
  readonly details: CatalogItemDetails | null;
  readonly imageUrl: string | null;
}

export interface CatalogItemRecord extends CatalogItemDraft {
  readonly id: OpaqueId;
  readonly agencyId: OpaqueId;
  readonly archived: boolean;
  readonly useCount: number;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lockVersion: bigint;
  /** The first picture (list thumbnail) and the number of pictures; pictures have their own routes. */
  readonly firstImageId: string | null;
  readonly imageCount: number;
}

export interface CatalogListQuery {
  readonly q: string | null;
  readonly category: QuoteLineCategory | null;
  readonly limit: number;
}

/**
 * Accent- and case-insensitive matching. The same character map is applied in SQL (translate(lower(...)))
 * and to the search text here, so both sides compare on plain ASCII letters.
 */
export const CATALOG_SEARCH_FROM = "áàâãäéèêëíìîïóòôõöúùûüçñÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇÑ";
export const CATALOG_SEARCH_TO = "aaaaaeeeeiiiiooooouuuucnaaaaaeeeeiiiiooooouuuucn";

export const normalizeCatalogSearch = (value: string): string =>
  [...value.toLowerCase()]
    .map((character) => {
      const index = CATALOG_SEARCH_FROM.indexOf(character);
      return index === -1 ? character : CATALOG_SEARCH_TO.charAt(index);
    })
    .join("")
    .trim();

export class CatalogItemNotFoundError extends Error {
  constructor() {
    super("catalog item not found");
    this.name = "CatalogItemNotFoundError";
  }
}

export class CatalogItemStaleError extends Error {
  constructor() {
    super("catalog item lock version is stale");
    this.name = "CatalogItemStaleError";
  }
}

export class CatalogItemArchivedError extends Error {
  readonly code = "CATALOG_ITEM_ARCHIVED";
  constructor() {
    super("catalog item is archived");
    this.name = "CatalogItemArchivedError";
  }
}

/** Category-scoped details: flight fields only on FLIGHT, accommodation fields only on ACCOMMODATION. */
const validateDetails = (
  value: unknown,
  category: QuoteLineCategory,
): CatalogItemDetails | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) fail("details must be an object");
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!CATALOG_DETAIL_KEYS.includes(key)) fail(`details.${key} is not a catalog field`);
  }
  const flightUsed = CATALOG_FLIGHT_DETAIL_KEYS.some(
    (key) => record[key] !== undefined && record[key] !== null && record[key] !== "",
  );
  const accommodationUsed = CATALOG_ACCOMMODATION_DETAIL_KEYS.some(
    (key) => record[key] !== undefined && record[key] !== null && record[key] !== "",
  );
  if (category !== "FLIGHT" && flightUsed) fail("Flight details are only allowed on FLIGHT items");
  if (category !== "ACCOMMODATION" && accommodationUsed) {
    fail("Accommodation details are only allowed on ACCOMMODATION items");
  }
  const fromIata = asOptionalIata(record["fromIata"], "details.fromIata");
  const toIata = asOptionalIata(record["toIata"], "details.toIata");
  if (fromIata !== null && toIata !== null && fromIata === toIata) {
    fail("Flight airports must differ");
  }
  const cleaned: Record<string, string | null> = {
    fromIata,
    toIata,
    departTime: asOptionalTime(record["departTime"], "details.departTime"),
    arriveTime: asOptionalTime(record["arriveTime"], "details.arriveTime"),
    carrier: asOptionalText(record["carrier"], "details.carrier", 80),
    flightNumber: asOptionalText(record["flightNumber"], "details.flightNumber", 12),
    baggage: asOptionalText(record["baggage"], "details.baggage", 120),
    roomType: asOptionalText(record["roomType"], "details.roomType", 120),
    boardBasis: asOptionalText(record["boardBasis"], "details.boardBasis", 80),
    location: asOptionalText(record["location"], "details.location", 200),
  };
  const present = Object.entries(cleaned).filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  return present.length === 0 ? null : (Object.fromEntries(present) as CatalogItemDetails);
};

/** Validates a staff-entered catalog item; absent money stays null (unknown), not zero. */
export const validateCatalogItemDraft = (input: unknown): CatalogItemDraft => {
  const record = (input ?? {}) as Record<string, unknown>;
  const category = record["category"];
  if (typeof category !== "string" || !(QUOTE_CATEGORIES as readonly string[]).includes(category)) {
    fail("Catalog category is invalid");
  }
  const lineCategory = category as QuoteLineCategory;
  const currency = record["currency"] ?? "EUR";
  if (typeof currency !== "string" || !/^[A-Z]{3}$/u.test(currency)) {
    fail("Catalog currency must be a three-letter code");
  }
  return {
    category: lineCategory,
    service: asText(record["service"], "service", CATALOG_SERVICE_MAX_LENGTH, 1),
    supplierName: asOptionalText(
      record["supplierName"],
      "supplierName",
      CATALOG_SUPPLIER_MAX_LENGTH,
    ),
    description: asOptionalText(
      record["description"],
      "description",
      CATALOG_DESCRIPTION_MAX_LENGTH,
    ),
    netSupplierMinor: asOptionalMoney(record["netSupplierMinor"], "netSupplierMinor"),
    recommendedMinor: asOptionalMoney(record["recommendedMinor"], "recommendedMinor"),
    pvpMinor: asOptionalMoney(record["pvpMinor"], "pvpMinor"),
    currency: currency as string,
    details: validateDetails(record["details"], lineCategory),
    imageUrl: asOptionalHttps(record["imageUrl"], "imageUrl"),
  };
};

export const validateCatalogListLimit = (limit: number): number => {
  if (!Number.isSafeInteger(limit)) fail("Catalog list limit is invalid");
  return asInteger(limit, "limit", 1, CATALOG_LIST_MAXIMUM_LIMIT);
};
