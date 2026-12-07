// Quote pictures (prints, photos, logos): what a file may be, what a picture record holds, and how a PATCH is
// checked. The type is sniffed from the magic bytes (PNG, JPEG, WEBP); a declared type that disagrees is refused.
// The size and the width/height are read from the header; a header that cannot be read leaves them null.
// Purpose: REFERENCE pictures are internal to the agency and never reach a snapshot or a public route; PROPOSAL
// pictures may be placed in the customer proposal (the cover or a line).

import { asOptionalText, asInteger, fail } from "./quote-model.js";
import {
  QUOTE_UUID_PATTERN,
  isQuoteUuid,
  QUOTE_IMAGE_MIMES,
  QUOTE_IMAGE_PURPOSES,
  type QuoteImageMime,
  type QuoteImagePurpose,
  type QuoteImageAttribution,
  type QuoteImageRecord,
} from "./quote-image-record.js";

export {
  QUOTE_UUID_PATTERN,
  isQuoteUuid,
  QUOTE_IMAGE_MIMES,
  QUOTE_IMAGE_PURPOSES,
  type QuoteImageAttribution,
  type QuoteImageMime,
  type QuoteImagePurpose,
  type QuoteImageRecord,
};

export const QUOTE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const QUOTE_IMAGES_MAX_PER_QUOTE = 60;
export const QUOTE_IMAGE_CAPTION_MAX_LENGTH = 200;

export type QuoteImageRejection = "EMPTY" | "TOO_LARGE" | "UNSUPPORTED_TYPE" | "TYPE_MISMATCH";

const startsWith = (bytes: Uint8Array, signature: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + signature.length &&
  signature.every((value, index) => bytes[offset + index] === value);

/** The type the bytes say they are, or null when they are none of PNG, JPEG or WEBP. */
export const sniffQuoteImageMime = (bytes: Uint8Array): QuoteImageMime | null => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8)
  ) {
    return "image/webp";
  }
  return null;
};

const uint32be = (bytes: Uint8Array, offset: number): number =>
  (((bytes[offset] ?? 0) << 24) |
    ((bytes[offset + 1] ?? 0) << 16) |
    ((bytes[offset + 2] ?? 0) << 8) |
    (bytes[offset + 3] ?? 0)) >>>
  0;

const uint16be = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);

const uint24le = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8) | ((bytes[offset + 2] ?? 0) << 16);

const dimensionsOfPng = (bytes: Uint8Array): Dimensions | null =>
  bytes.length >= 24 ? { width: uint32be(bytes, 16), height: uint32be(bytes, 20) } : null;

const dimensionsOfJpeg = (bytes: Uint8Array): Dimensions | null => {
  let offset = 2;
  while (offset + 9 < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const isStartOfFrame =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isStartOfFrame) {
      return { height: uint16be(bytes, offset + 5), width: uint16be(bytes, offset + 7) };
    }
    offset += 2 + uint16be(bytes, offset + 2);
  }
  return null;
};

const dimensionsOfWebp = (bytes: Uint8Array): Dimensions | null => {
  const chunk = String.fromCharCode(bytes[12] ?? 0, bytes[13] ?? 0, bytes[14] ?? 0, bytes[15] ?? 0);
  if (chunk === "VP8X" && bytes.length >= 30) {
    return { width: uint24le(bytes, 24) + 1, height: uint24le(bytes, 27) + 1 };
  }
  if (chunk === "VP8L" && bytes.length >= 25 && bytes[20] === 0x2f) {
    const bits = uint32le(bytes, 21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && bytes.length >= 30) {
    return { width: uint16le(bytes, 26) & 0x3fff, height: uint16le(bytes, 28) & 0x3fff };
  }
  return null;
};

const uint16le = (bytes: Uint8Array, offset: number): number =>
  (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);

const uint32le = (bytes: Uint8Array, offset: number): number =>
  ((bytes[offset] ?? 0) |
    ((bytes[offset + 1] ?? 0) << 8) |
    ((bytes[offset + 2] ?? 0) << 16) |
    ((bytes[offset + 3] ?? 0) << 24)) >>>
  0;

export interface Dimensions {
  readonly width: number;
  readonly height: number;
}

/** Width and height from the header, or null when the header is not readable. */
export const quoteImageDimensions = (
  bytes: Uint8Array,
  mime: QuoteImageMime,
): Dimensions | null => {
  const found =
    mime === "image/png"
      ? dimensionsOfPng(bytes)
      : mime === "image/jpeg"
        ? dimensionsOfJpeg(bytes)
        : dimensionsOfWebp(bytes);
  if (found === null || found.width < 1 || found.height < 1) return null;
  if (found.width > 100_000 || found.height > 100_000) return null;
  return found;
};

/** The sniffed type when the picture is acceptable, with its size and dimensions. */
export const checkQuoteImageBytes = (
  bytes: Uint8Array,
  declaredMime: string | null,
):
  | {
      readonly ok: true;
      readonly mime: QuoteImageMime;
      readonly sizeBytes: number;
      readonly width: number | null;
      readonly height: number | null;
    }
  | { readonly ok: false; readonly reason: QuoteImageRejection } => {
  if (bytes.length === 0) return { ok: false, reason: "EMPTY" };
  if (bytes.length > QUOTE_IMAGE_MAX_BYTES) return { ok: false, reason: "TOO_LARGE" };
  const sniffed = sniffQuoteImageMime(bytes);
  if (sniffed === null) return { ok: false, reason: "UNSUPPORTED_TYPE" };
  if (declaredMime !== null && declaredMime !== sniffed)
    return { ok: false, reason: "TYPE_MISMATCH" };
  const dimensions = quoteImageDimensions(bytes, sniffed);
  return {
    ok: true,
    mime: sniffed,
    sizeBytes: bytes.length,
    width: dimensions?.width ?? null,
    height: dimensions?.height ?? null,
  };
};

/** A PATCH after validation: every field is set (the application merges it over the stored picture). */
export interface QuoteImagePatch {
  readonly purpose: QuoteImagePurpose;
  readonly lineId: string | null;
  readonly isCover: boolean;
  readonly caption: string | null;
  readonly position: number;
}

const PURPOSE_TEXT = QUOTE_IMAGE_PURPOSES.join(", ");

/**
 * Validates a PATCH body. Absent fields keep their stored value, so the caller passes the current picture
 * (its purpose, line, cover, caption and position) as the base.
 */
export const validateQuoteImagePatch = (
  input: unknown,
  current: QuoteImagePatch,
): QuoteImagePatch => {
  const record = (input ?? {}) as Record<string, unknown>;
  const purposeValue = record["purpose"] ?? current.purpose;
  if (
    typeof purposeValue !== "string" ||
    !(QUOTE_IMAGE_PURPOSES as readonly string[]).includes(purposeValue)
  ) {
    fail(`purpose must be one of ${PURPOSE_TEXT}`);
  }
  const purpose = purposeValue as QuoteImagePurpose;
  const lineId =
    record["lineId"] === undefined
      ? current.lineId
      : record["lineId"] === null
        ? null
        : uuidText(record["lineId"], "lineId");
  const requestedCover: boolean =
    record["isCover"] === undefined
      ? current.isCover
      : typeof record["isCover"] === "boolean"
        ? record["isCover"]
        : fail("isCover must be a boolean");
  // A picture taken out of the proposal stops being its cover; asking for both at once is still an error.
  const wantsCover = record["isCover"] === true;
  if (wantsCover && purpose !== "PROPOSAL") fail("Only a PROPOSAL picture can be the cover");
  const isCover = purpose === "PROPOSAL" && requestedCover;
  const caption =
    record["caption"] === undefined
      ? current.caption
      : asOptionalText(record["caption"], "caption", QUOTE_IMAGE_CAPTION_MAX_LENGTH);
  const position =
    record["position"] === undefined
      ? current.position
      : asInteger(record["position"], "position", 0, QUOTE_IMAGES_MAX_PER_QUOTE - 1);
  return { purpose, lineId, isCover, caption, position };
};

const uuidText = (value: unknown, label: string): string => {
  if (typeof value !== "string" || !QUOTE_UUID_PATTERN.test(value))
    fail(`${label} must be an identifier`);
  return (value as string).toLowerCase();
};

/**
 * A picture of a sent snapshot, as the snapshot names it: the id, the caption and, for an imported free picture,
 * its credits (the key is absent otherwise, so snapshots without credits keep their shape).
 */
export interface ProposalImageRef {
  readonly imageId: string;
  readonly caption: string | null;
  readonly attribution?: QuoteImageAttribution;
}

export const proposalImageRef = (image: QuoteImageRecord): ProposalImageRef => ({
  imageId: image.id,
  caption: image.caption,
  ...(image.attribution === null ? {} : { attribution: image.attribution }),
});
