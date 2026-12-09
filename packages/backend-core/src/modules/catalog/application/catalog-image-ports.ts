// The persistence port of catalog pictures (kept apart from the use cases so the copy helpers can use it too).

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { StoredDocumentFile } from "../../documents/domain/document-file.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image.js";
import type { CatalogImagePatch, CatalogImageRecord } from "../domain/catalog-image.js";

export interface StoredCatalogImage {
  readonly record: CatalogImageRecord;
  readonly file: StoredDocumentFile;
}

export interface NewCatalogImage {
  readonly id: string;
  readonly file: StoredDocumentFile;
  readonly mime: string;
  readonly width: number | null;
  readonly height: number | null;
  readonly caption: string | null;
  readonly attribution: QuoteImageAttribution | null;
}

export type CatalogImageInsertOutcome = "CREATED" | "NOT_FOUND" | "TOO_MANY";

export interface CatalogImageRepository {
  /** Null when the item does not exist. */
  listImages(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly CatalogImageRecord[] | null>;
  readImage(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    imageId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<StoredCatalogImage | null>;
  insertImage(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    image: NewCatalogImage,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<CatalogImageInsertOutcome>;
  /** Outcome text: UPDATED, NOT_FOUND or STALE. */
  updateImage(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion: bigint,
    patch: CatalogImagePatch,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Outcome text: DELETED, NOT_FOUND or STALE. */
  deleteImage(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion: bigint,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
}
