// The stored-picture record and its fixed vocabularies, apart from the rules so that the quote model can use it.

export const QUOTE_IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type QuoteImageMime = (typeof QUOTE_IMAGE_MIMES)[number];

export const QUOTE_IMAGE_PURPOSES = ["REFERENCE", "PROPOSAL"] as const;
export type QuoteImagePurpose = (typeof QUOTE_IMAGE_PURPOSES)[number];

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
  readonly lockVersion: bigint;
  readonly createdAt: string;
  readonly updatedAt: string;
}
