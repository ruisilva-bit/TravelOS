// Staff operations on catalog item pictures: upload (checked by content, stored encrypted), list, read, change
// caption/position (optimistic lock per picture), delete, and the free-photo imports. Reads need quote.view,
// every change quote.edit (same sets as the rest of the catalog). Archiving an item keeps its pictures.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import { checkQuoteImageBytes, isQuoteUuid } from "../../quotes/domain/quote-image.js";
import { QuoteStaleError } from "../../quotes/domain/quote-model.js";
import { QuoteImageRejectedError } from "../../quotes/application/quote-image-ports.js";
import type { PixabayImageSource } from "../../places/application/pixabay-operations.js";
import {
  fetchCommonsPicture,
  fetchPixabayPicture,
  type FetchedPicture,
} from "../../quotes/application/staff-quote-commons-import.js";
import { requireStore } from "../../quotes/application/quote-image-storage.js";
import type { DocumentFileStore } from "../../documents/domain/document-file.js";
import type { CommonsImageSource } from "../../places/application/place-lookup-operations.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { validateCatalogImagePatch, type CatalogImageRecord } from "../domain/catalog-image.js";
import { CatalogItemNotFoundError } from "../domain/catalog-item.js";
import type { CatalogImageRepository } from "./catalog-image-ports.js";
import { storeCatalogPicture } from "./catalog-image-storage.js";
import { CATALOG_PERMISSION_REQUIREMENTS } from "./staff-catalog-operations.js";

export interface StaffCatalogImageOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: CatalogImageRepository;
  /** Null when the document key is missing: uploads and reads answer DOCUMENTS_UNAVAILABLE. */
  readonly fileStore: DocumentFileStore | null;
  readonly newId: () => string;
  /** Wikimedia Commons: the free picture behind a title (resolved server side, never from a client URL). */
  readonly commons: CommonsImageSource;
  /** Pixabay: absent (or without a key) the import answers PixabayNotConfiguredError. */
  readonly pixabay?: PixabayImageSource;
}

export interface DecodedCatalogImage {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface StaffCatalogImageOperations {
  /** Null when the item does not exist. */
  listImages(
    cookieHeader: unknown,
    itemId: OpaqueId,
  ): Promise<{ readonly images: readonly CatalogImageRecord[] } | null>;
  /** Null when the item does not exist. Throws QuoteImageRejectedError or QuoteRuleError(TOO_MANY_IMAGES). */
  uploadImage(
    cookieHeader: unknown,
    itemId: OpaqueId,
    input: { readonly mime: string | null; readonly bytes: Uint8Array },
  ): Promise<CatalogImageRecord | null>;
  /** A free Commons picture with its credits. Null when the item does not exist. */
  importFromCommons(
    cookieHeader: unknown,
    itemId: OpaqueId,
    fileTitle: unknown,
  ): Promise<CatalogImageRecord | null>;
  /** A Pixabay photo (found again by its id) with its credits. Null when the item does not exist. */
  importFromPixabay(
    cookieHeader: unknown,
    itemId: OpaqueId,
    pixabayId: unknown,
  ): Promise<CatalogImageRecord | null>;
  readImage(
    cookieHeader: unknown,
    itemId: OpaqueId,
    imageId: OpaqueId,
  ): Promise<DecodedCatalogImage | null>;
  updateImage(
    cookieHeader: unknown,
    itemId: OpaqueId,
    imageId: OpaqueId,
    input: { readonly expectedLockVersion: bigint; readonly patch: unknown },
  ): Promise<CatalogImageRecord>;
  deleteImage(
    cookieHeader: unknown,
    itemId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion?: bigint,
  ): Promise<void>;
}

const requireUuid = (value: unknown): OpaqueId => {
  if (!isQuoteUuid(value)) throw new CatalogItemNotFoundError();
  return asOpaqueId(value.toLowerCase());
};

export const createStaffCatalogImageOperations = (
  dependencies: StaffCatalogImageOperationsDependencies,
): StaffCatalogImageOperations => {
  const { repository } = dependencies;
  const agencyOf = (authorization: { session: { agencyId: string } }): OpaqueId =>
    asOpaqueId(authorization.session.agencyId);
  const authorizeEdit = (cookieHeader: unknown) =>
    authorizeOperation(dependencies, cookieHeader, null, CATALOG_PERMISSION_REQUIREMENTS.EDIT);

  const storeFetched = (
    authorization: StaffAuthorizationOperationProof,
    itemId: OpaqueId,
    fetched: FetchedPicture,
  ) =>
    storeCatalogPicture(
      dependencies,
      { agencyId: agencyOf(authorization), itemId, authorization },
      fetched.picture,
      { caption: null, attribution: fetched.attribution },
    );

  return {
    async listImages(cookieHeader, itemId) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.VIEW,
      );
      const images = await repository.listImages(
        agencyOf(authorization),
        requireUuid(itemId),
        authorization,
      );
      return images === null ? null : { images };
    },

    async uploadImage(cookieHeader, itemId, input) {
      const authorization = await authorizeEdit(cookieHeader);
      const key = requireUuid(itemId);
      const checked = checkQuoteImageBytes(input.bytes, input.mime);
      if (!checked.ok) throw new QuoteImageRejectedError(checked.reason);
      return storeCatalogPicture(
        dependencies,
        { agencyId: agencyOf(authorization), itemId: key, authorization },
        { bytes: input.bytes, mime: checked.mime, width: checked.width, height: checked.height },
        { caption: null, attribution: null },
      );
    },

    async importFromCommons(cookieHeader, itemId, fileTitle) {
      const authorization = await authorizeEdit(cookieHeader);
      const key = requireUuid(itemId);
      return storeFetched(
        authorization,
        key,
        await fetchCommonsPicture(dependencies.commons, fileTitle),
      );
    },

    async importFromPixabay(cookieHeader, itemId, pixabayId) {
      const authorization = await authorizeEdit(cookieHeader);
      const key = requireUuid(itemId);
      return storeFetched(
        authorization,
        key,
        await fetchPixabayPicture(dependencies.pixabay, pixabayId),
      );
    },

    async readImage(cookieHeader, itemId, imageId) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.VIEW,
      );
      const stored = await repository.readImage(
        agencyOf(authorization),
        requireUuid(itemId),
        requireUuid(imageId),
        authorization,
      );
      if (stored === null) return null;
      const bytes = await requireStore(dependencies.fileStore).read(stored.file);
      return { mime: stored.record.mime, bytes };
    },

    async updateImage(cookieHeader, itemId, imageId, input) {
      const authorization = await authorizeEdit(cookieHeader);
      const key = requireUuid(itemId);
      const image = requireUuid(imageId);
      const agencyId = agencyOf(authorization);
      const stored = await repository.readImage(agencyId, key, image, authorization);
      if (stored === null) throw new CatalogItemNotFoundError();
      const patch = validateCatalogImagePatch(input.patch, {
        caption: stored.record.caption,
        position: stored.record.position,
      });
      const outcome = await repository.updateImage(
        agencyId,
        key,
        image,
        input.expectedLockVersion,
        patch,
        authorization,
      );
      if (outcome === "STALE") throw new QuoteStaleError();
      if (outcome === "NOT_FOUND") throw new CatalogItemNotFoundError();
      if (outcome !== "UPDATED") throw new Error(`Unexpected catalog image outcome: ${outcome}`);
      const updated = await repository.readImage(agencyId, key, image, authorization);
      if (updated === null) throw new CatalogItemNotFoundError();
      return updated.record;
    },

    async deleteImage(cookieHeader, itemId, imageId, expectedLockVersion) {
      const authorization = await authorizeEdit(cookieHeader);
      const key = requireUuid(itemId);
      const image = requireUuid(imageId);
      const agencyId = agencyOf(authorization);
      const stored = await repository.readImage(agencyId, key, image, authorization);
      if (stored === null) throw new CatalogItemNotFoundError();
      const outcome = await repository.deleteImage(
        agencyId,
        key,
        image,
        expectedLockVersion ?? stored.record.lockVersion,
        authorization,
      );
      if (outcome === "STALE") throw new QuoteStaleError();
      if (outcome === "NOT_FOUND") throw new CatalogItemNotFoundError();
      if (outcome !== "DELETED") throw new Error(`Unexpected catalog image outcome: ${outcome}`);
      // The row is gone; the file follows. A file that is already missing is not an error.
      await requireStore(dependencies.fileStore).remove(stored.file.storagePath);
    },
  };
};

export * from "./catalog-image-ports.js";
