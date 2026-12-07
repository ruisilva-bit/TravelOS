// The stored-picture record and its fixed vocabularies, apart from the rules so that the quote model can use it.

/** The one definition of a UUID in text form, shared by every quote-picture check (case-insensitive). */
export const QUOTE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const isQuoteUuid = (value: unknown): value is string =>
  typeof value === "string" && QUOTE_UUID_PATTERN.test(value);

export const QUOTE_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type QuoteImageMime = (typeof QUOTE_IMAGE_MIMES)[number];

export const QUOTE_IMAGE_PURPOSES = ["REFERENCE", "PROPOSAL"] as const;
export type QuoteImagePurpose = (typeof QUOTE_IMAGE_PURPOSES)[number];

/** Credits of a picture imported from Wikimedia Commons (free licences only). */
export interface QuoteImageAttribution {
  readonly author: string | null;
  readonly licence: string;
  readonly licenceUrl: string | null;
  readonly sourceUrl: string | null;
}

/** Metadata of a stored picture, as the API returns it (no key material, no storage path). */
export interface QuoteImageRecord {
  readonly id: string;
  readonly quoteId: string;
  readonly mime: QuoteImageMime;
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly purpose: QuoteImagePurpose;
  readonly lineId: string | null;
  readonly isCover: boolean;
  readonly caption: string | null;
  readonly position: number;
  /** Credits of an imported free picture; null for every other picture. */
  readonly attribution: QuoteImageAttribution | null;
  readonly lockVersion: bigint;
  readonly createdAt: string;
  readonly updatedAt: string;
}
