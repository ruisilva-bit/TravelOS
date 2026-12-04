import type { QuoteLine } from "../quote-format.js";
import type { CatalogItem } from "./catalog-cells.js";

type MoneyField = "netSupplierMinor" | "recommendedMinor" | "pvpMinor";

const PRICES: readonly [MoneyField, "netSupplierMinor" | "recommendedMinor" | "pvpMinor"][] = [
  ["netSupplierMinor", "netSupplierMinor"],
  ["recommendedMinor", "recommendedMinor"],
  ["pvpMinor", "pvpMinor"],
];

const sameCurrency = (item: CatalogItem, currency: string): boolean => item.currency === currency;

/** The prices a catalog item would write (only the ones it has, and only in the quote's currency). */
export const catalogPrices = (item: CatalogItem, currency: string): Partial<QuoteLine> => {
  if (!sameCurrency(item, currency)) return {};
  const patch: Partial<QuoteLine> = {};
  for (const [line, catalog] of PRICES) {
    const value = item[catalog];
    if (value !== null) patch[line] = value;
  }
  return patch;
};

/** True when picking the item would replace a price the line already has with a different one. */
export const wouldOverwritePrices = (
  line: QuoteLine,
  item: CatalogItem,
  currency: string,
): boolean => {
  const prices = catalogPrices(item, currency);
  return PRICES.some(
    ([field]) =>
      line[field] !== "0" && prices[field] !== undefined && prices[field] !== line[field],
  );
};

/** The text, category and detail fields of the item as a line patch (no prices). */
export const catalogFields = (item: CatalogItem): Partial<QuoteLine> => {
  const details = item.details ?? {};
  return {
    service: item.service,
    category: item.category,
    supplier: item.supplierName,
    ...(item.description === null ? {} : { description: item.description }),
    ...(item.imageUrl === null ? {} : { imageUrl: item.imageUrl }),
    ...(item.category === "FLIGHT"
      ? {
          fromIata: details.fromIata ?? null,
          toIata: details.toIata ?? null,
          departTime: details.departTime ?? null,
          arriveTime: details.arriveTime ?? null,
          carrier: details.carrier ?? null,
          flightNumber: details.flightNumber ?? null,
          baggage: details.baggage ?? null,
        }
      : {}),
    ...(item.category === "ACCOMMODATION"
      ? {
          roomType: details.roomType ?? null,
          boardBasis: details.boardBasis ?? null,
          location: details.location ?? null,
        }
      : {}),
  };
};
