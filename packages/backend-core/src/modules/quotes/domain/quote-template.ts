// Quote templates (modelos): a reusable quote payload with no customer data and no fixed dates. Line dates
// are stored as day offsets from the quote's start date, so a template can be used for any trip.
import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type {
  QuoteLineCategory,
  QuoteLineSection,
  QuoteRoundingUnit,
} from "./quote-calculations.js";
import {
  asMoney,
  asText,
  fail,
  validateQuoteLineDraft,
  type QuoteAggregate,
  type QuoteLineDraft,
} from "./quote-model.js";

export const QUOTE_TEMPLATE_NAME_MAX_LENGTH = 120;
export const QUOTE_TEMPLATE_LIST_LIMIT = 100;
const DAY_MS = 86_400_000;

export interface QuoteTemplateLinePayload {
  readonly section: QuoteLineSection;
  readonly category: QuoteLineCategory;
  readonly service: string;
  readonly supplier: string | null;
  readonly description: string | null;
  readonly quantity: number;
  /** Money as decimal strings: the payload is JSON. */
  readonly netSupplierMinor: string;
  readonly recommendedMinor: string;
  readonly pvpMinor: string;
  readonly customerVisible: boolean;
  readonly imageUrl: string | null;
  readonly fromIata: string | null;
  readonly toIata: string | null;
  readonly departTime: string | null;
  readonly arriveTime: string | null;
  readonly carrier: string | null;
  readonly flightNumber: string | null;
  readonly baggage: string | null;
  readonly roomType: string | null;
  readonly boardBasis: string | null;
  readonly location: string | null;
  /** Days after the quote start date; null when the line has no date or the quote had no start date. */
  readonly startOffsetDays: number | null;
  readonly endOffsetDays: number | null;
}

export interface QuoteTemplatePayloadV1 {
  readonly version: 1;
  /** Trip length in days (end minus start) when both dates were known. */
  readonly durationDays: number | null;
  readonly header: {
    readonly intro: string | null;
    readonly excludedItems: readonly string[];
    readonly heroImageUrl: string | null;
    /** Absent in templates saved before the proposal title existed. Pictures are never part of a template. */
    readonly proposalTitle?: string | null;
    readonly targetMarginBp: number;
    readonly agencyNetShareBp: number;
    readonly depositBp: number;
    readonly balanceDueDays: number;
    readonly roundingUnit: QuoteRoundingUnit;
  };
  readonly days: readonly {
    readonly dayIndex: number;
    readonly title: string;
    readonly description: string | null;
  }[];
  readonly lines: readonly QuoteTemplateLinePayload[];
}

export interface QuoteTemplateRecord {
  readonly id: OpaqueId;
  readonly name: string;
  readonly createdAt: string;
  readonly lineCount: number;
  readonly dayCount: number;
}

/** Whole days between two ISO calendar dates (end minus start). */
export const diffIsoDays = (startDate: string, endDate: string): number =>
  Math.round(
    (Date.parse(`${endDate}T00:00:00.000Z`) - Date.parse(`${startDate}T00:00:00.000Z`)) / DAY_MS,
  );

export const addIsoDays = (isoDate: string, days: number): string =>
  new Date(Date.parse(`${isoDate}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Builds the payload from a quote aggregate: offsets instead of dates, and no customer or trip identity. */
export const buildQuoteTemplatePayload = (aggregate: QuoteAggregate): QuoteTemplatePayloadV1 => {
  const { startDate, endDate } = aggregate.quote;
  const offset = (date: string | null): number | null =>
    startDate !== null && date !== null ? diffIsoDays(startDate, date) : null;
  return {
    version: 1,
    durationDays: startDate !== null && endDate !== null ? diffIsoDays(startDate, endDate) : null,
    header: {
      intro: aggregate.quote.intro,
      excludedItems: [...aggregate.quote.excludedItems],
      heroImageUrl: aggregate.quote.heroImageUrl,
      proposalTitle: aggregate.quote.proposalTitle,
      targetMarginBp: aggregate.quote.targetMarginBp,
      agencyNetShareBp: aggregate.quote.agencyNetShareBp,
      depositBp: aggregate.quote.depositBp,
      balanceDueDays: aggregate.quote.balanceDueDays,
      roundingUnit: aggregate.quote.roundingUnit,
    },
    days: aggregate.days.map((day) => ({
      dayIndex: day.dayIndex,
      title: day.title,
      description: day.description,
    })),
    lines: aggregate.lines.map((line) => ({
      section: line.section,
      category: line.category,
      service: line.service,
      supplier: line.supplier,
      description: line.description,
      quantity: line.quantity,
      netSupplierMinor: line.netSupplierMinor.toString(),
      recommendedMinor: line.recommendedMinor.toString(),
      pvpMinor: line.pvpMinor.toString(),
      customerVisible: line.customerVisible,
      imageUrl: line.imageUrl,
      fromIata: line.fromIata,
      toIata: line.toIata,
      departTime: line.departTime,
      arriveTime: line.arriveTime,
      carrier: line.carrier,
      flightNumber: line.flightNumber,
      baggage: line.baggage,
      roomType: line.roomType,
      boardBasis: line.boardBasis,
      location: line.location,
      startOffsetDays: offset(line.startDate),
      endOffsetDays: offset(line.endDate),
    })),
  };
};

/** Reads a stored payload back. Anything unexpected is refused rather than guessed at. */
export const parseQuoteTemplatePayload = (value: unknown): QuoteTemplatePayloadV1 => {
  if (value === null || typeof value !== "object") fail("Quote template payload is invalid");
  const record = value as Record<string, unknown>;
  if (record["version"] !== 1) fail("Quote template payload version is unsupported");
  if (!Array.isArray(record["lines"]) || !Array.isArray(record["days"])) {
    fail("Quote template payload is invalid");
  }
  return value as QuoteTemplatePayloadV1;
};

export interface MaterializedTemplateLine {
  readonly section: QuoteLineSection;
  readonly draft: QuoteLineDraft;
}

/**
 * Turns a stored template into drafts for a new quote. Dates are the start date plus each offset; with no
 * start date every line is left undated.
 */
export const materializeQuoteTemplate = (
  payload: QuoteTemplatePayloadV1,
  startDate: string | null,
): { readonly lines: readonly MaterializedTemplateLine[] } => ({
  lines: payload.lines.map((line) => {
    const draft = validateQuoteLineDraft({
      category: line.category,
      service: line.service,
      supplier: line.supplier,
      description: line.description,
      startDate:
        startDate !== null && line.startOffsetDays !== null
          ? addIsoDays(startDate, line.startOffsetDays)
          : null,
      endDate:
        startDate !== null && line.endOffsetDays !== null
          ? addIsoDays(startDate, line.endOffsetDays)
          : null,
      quantity: line.quantity,
      netSupplierMinor: asMoney(BigInt(line.netSupplierMinor), "netSupplierMinor"),
      recommendedMinor: asMoney(BigInt(line.recommendedMinor), "recommendedMinor"),
      pvpMinor: asMoney(BigInt(line.pvpMinor), "pvpMinor"),
      customerVisible: line.customerVisible,
      imageUrl: line.imageUrl,
      fromIata: line.fromIata,
      toIata: line.toIata,
      departTime: line.departTime,
      arriveTime: line.arriveTime,
      carrier: line.carrier,
      flightNumber: line.flightNumber,
      baggage: line.baggage,
      roomType: line.roomType,
      boardBasis: line.boardBasis,
      location: line.location,
    });
    return { section: line.section, draft };
  }),
});

export const validateQuoteTemplateName = (value: unknown): string =>
  asText(value, "name", QUOTE_TEMPLATE_NAME_MAX_LENGTH, 1);
