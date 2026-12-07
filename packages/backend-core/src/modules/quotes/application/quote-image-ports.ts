// The persistence port of quote pictures and the error of a refused upload, kept apart so the use cases
// (upload, Commons import, shared storing) can all depend on them without depending on each other.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { StoredDocumentFile } from "../../documents/domain/document-file.js";
import type {
  QuoteImagePatch,
  QuoteImageRecord,
  QuoteImageRejection,
} from "../domain/quote-image.js";
import type { QuoteImageAttribution } from "../domain/quote-image-record.js";

/** An upload refused before anything is stored: the reason is the API answer. */
export class QuoteImageRejectedError extends Error {
  constructor(readonly reason: QuoteImageRejection) {
    super(reason);
    this.name = "QuoteImageRejectedError";
  }
}

export interface StoredQuoteImage {
  readonly record: QuoteImageRecord;
  readonly file: StoredDocumentFile;
  readonly sha256: string;
}

/** What the public route needs: the stored file of a PROPOSAL picture named by a live, valid snapshot. */
export interface SharedQuoteImage {
  readonly mime: string;
  readonly file: StoredDocumentFile;
}

export interface NewQuoteImage {
  readonly id: string;
  readonly file: StoredDocumentFile;
  readonly mime: string;
  readonly width: number | null;
  readonly height: number | null;
}

export type QuoteImageInsertOutcome = "CREATED" | "NOT_FOUND" | "TOO_MANY";

export interface QuoteImageRepository {
  /** Null when the quote does not exist. */
  listImages(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly QuoteImageRecord[] | null>;
  readImage(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<StoredQuoteImage | null>;
  insertImage(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    image: NewQuoteImage,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<QuoteImageInsertOutcome>;
  /** Outcome text: UPDATED or NOT_FOUND. Written once, right after an imported picture is stored. */
  setAttribution(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    attribution: QuoteImageAttribution,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Outcome text of the CAS function: UPDATED, NOT_FOUND, STALE, INVALID or LINE_NOT_FOUND. */
  updateImage(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion: bigint,
    patch: QuoteImagePatch,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Outcome text: DELETED, NOT_FOUND or STALE. */
  deleteImage(
    agencyId: OpaqueId,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion: bigint,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Token-only: null unless the link is live AND the picture is PROPOSAL AND the snapshot names it. */
  readSharedImage(tokenHash: Uint8Array, imageId: string): Promise<SharedQuoteImage | null>;
}
