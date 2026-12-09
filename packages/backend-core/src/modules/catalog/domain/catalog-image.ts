// Catalog item pictures: the record the API returns and how a PATCH (caption, position) is checked. The bytes are
// checked with the same rules as quote pictures (PNG, JPEG, WEBP by magic bytes, at most 10 MB).

import { asInteger, asOptionalText } from "../../quotes/domain/quote-model.js";
import type { QuoteImageAttribution, QuoteImageMime } from "../../quotes/domain/quote-image.js";

export const CATALOG_IMAGES_MAX_PER_ITEM = 12;
export const CATALOG_IMAGE_CAPTION_MAX_LENGTH = 200;

/** Metadata of a stored catalog picture (no key material, no storage path). */
export interface CatalogImageRecord {
  readonly id: string;
  readonly catalogItemId: string;
  readonly mime: QuoteImageMime;
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly caption: string | null;
  readonly position: number;
  readonly attribution: QuoteImageAttribution | null;
  readonly lockVersion: bigint;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CatalogImagePatch {
  readonly caption: string | null;
  readonly position: number;
}

/** Absent fields keep their stored value, so the caller passes the current picture as the base. */
export const validateCatalogImagePatch = (
  input: unknown,
  current: CatalogImagePatch,
): CatalogImagePatch => {
  const record = (input ?? {}) as Record<string, unknown>;
  const caption =
    record["caption"] === undefined
      ? current.caption
      : asOptionalText(record["caption"], "caption", CATALOG_IMAGE_CAPTION_MAX_LENGTH);
  const position =
    record["position"] === undefined
      ? current.position
      : asInteger(record["position"], "position", 0, CATALOG_IMAGES_MAX_PER_ITEM - 1);
  return { caption, position };
};
