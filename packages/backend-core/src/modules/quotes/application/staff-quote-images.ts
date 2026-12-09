// Staff operations on quote pictures: upload (checked by content, stored encrypted), list, read, change the
// purpose/line/cover/caption/position (optimistic lock per picture) and delete. The customer reads only a
// PROPOSAL picture that the frozen snapshot of the token names (see readPublicQuoteImage). Permissions are checked
// here and again by the persistence adapter, with the same fixed sets.

import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  hashPresentedShareToken,
  isShareTokenShape,
  type ShareTokenCryptoPort,
} from "../../share-links/domain/share-token.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { type DocumentFileStore } from "../../documents/domain/document-file.js";
import type { CommonsImageSource } from "../../places/application/place-lookup-operations.js";
import {
  isQuoteUuid,
  checkQuoteImageBytes,
  validateQuoteImagePatch,
  type QuoteImageRecord,
} from "../domain/quote-image.js";
import { QuoteNotFoundError, QuoteRuleError, QuoteStaleError } from "../domain/quote-model.js";
import { QuoteImageRejectedError, type QuoteImageRepository } from "./quote-image-ports.js";
import type { PixabayImageSource } from "../../places/application/pixabay-operations.js";
import {
  fetchCommonsPicture,
  fetchPixabayPicture,
  importFetchedPicture,
} from "./staff-quote-commons-import.js";
import { requireStore, storeCheckedPicture } from "./quote-image-storage.js";
import { QUOTE_PERMISSION_REQUIREMENTS } from "./staff-quote-operations.js";

export interface StaffQuoteImageOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: QuoteImageRepository;
  /** Null when the document key is missing: uploads and reads answer DOCUMENTS_UNAVAILABLE. */
  readonly fileStore: DocumentFileStore | null;
  readonly newId: () => string;
  /** Wikimedia Commons: the free picture behind a title (resolved server side, never from a client URL). */
  readonly commons: CommonsImageSource;
  /** Pixabay: absent (or without a key) the import answers PixabayNotConfiguredError. */
  readonly pixabay?: PixabayImageSource;
}

export interface DecodedQuoteImage {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface StaffQuoteImageOperations {
  /** Null when the quote does not exist. */
  listImages(
    cookieHeader: unknown,
    quoteId: OpaqueId,
  ): Promise<{ readonly images: readonly QuoteImageRecord[] } | null>;
  /** Null when the quote does not exist. Throws QuoteImageRejectedError or QuoteRuleError(TOO_MANY_IMAGES). */
  uploadImage(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    input: { readonly mime: string | null; readonly bytes: Uint8Array },
  ): Promise<QuoteImageRecord | null>;
  /**
   * Imports a free Commons picture as a PROPOSAL picture with its credits. Null when the quote does not exist.
   * Throws CommonsImportRefusedError (unknown or not free), QuoteImageRejectedError (bytes not an image of the
   * declared type) or QuoteRuleError(TOO_MANY_IMAGES).
   */
  importFromCommons(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    fileTitle: unknown,
  ): Promise<QuoteImageRecord | null>;
  /**
   * Imports a Pixabay photo (found again by its id) as a PROPOSAL picture with its credits. Null when the quote
   * does not exist. Throws PixabayNotConfiguredError, PixabayImportRefusedError (unknown id), plus the errors of
   * importFromCommons.
   */
  importFromPixabay(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    pixabayId: unknown,
  ): Promise<QuoteImageRecord | null>;
  readImage(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    imageId: OpaqueId,
  ): Promise<DecodedQuoteImage | null>;
  updateImage(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    input: { readonly expectedLockVersion: bigint; readonly patch: unknown },
  ): Promise<QuoteImageRecord>;
  /**
   * With `expectedLockVersion` the delete is a compare-and-set on that picture (a client that saw an older
   * state gets the stale error); without it the stored version is used.
   */
  deleteImage(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    imageId: OpaqueId,
    expectedLockVersion?: bigint,
  ): Promise<void>;
}

export interface PublicQuoteImageOperations {
  /** Throws QuoteNotFoundError for anything that is not a PROPOSAL picture of this link's snapshot. */
  readPublicImage(token: unknown, imageId: string): Promise<DecodedQuoteImage>;
}

const requireUuid = (value: unknown): OpaqueId => {
  if (!isQuoteUuid(value)) throw new QuoteNotFoundError();
  return asOpaqueId(value.toLowerCase());
};

export const createStaffQuoteImageOperations = (
  dependencies: StaffQuoteImageOperationsDependencies,
): StaffQuoteImageOperations => {
  const { repository } = dependencies;
  const agencyOf = (authorization: { session: { agencyId: string } }): OpaqueId =>
    asOpaqueId(authorization.session.agencyId);

  return {
    async listImages(cookieHeader, quoteId) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.VIEW,
      );
      const images = await repository.listImages(
        agencyOf(authorization),
        requireUuid(quoteId),
        authorization,
      );
      return images === null ? null : { images };
    },

    async uploadImage(cookieHeader, quoteId, input) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      const key = requireUuid(quoteId);
      const agencyId = agencyOf(authorization);
      const checked = checkQuoteImageBytes(input.bytes, input.mime);
      if (!checked.ok) throw new QuoteImageRejectedError(checked.reason);
      return storeCheckedPicture(
        dependencies,
        { agencyId, quoteId: key, authorization },
        { bytes: input.bytes, mime: checked.mime, width: checked.width, height: checked.height },
        async (imageId) => {
          const stored = await repository.readImage(agencyId, key, imageId, authorization);
          if (stored === null) throw new Error("Quote image insert returned no row");
          return stored.record;
        },
      );
    },

    async importFromCommons(cookieHeader, quoteId, fileTitle) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      return importFetchedPicture(
        dependencies,
        { agencyId: agencyOf(authorization), quoteId: requireUuid(quoteId), authorization },
        await fetchCommonsPicture(dependencies.commons, fileTitle),
      );
    },

    async importFromPixabay(cookieHeader, quoteId, pixabayId) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      return importFetchedPicture(
        dependencies,
        { agencyId: agencyOf(authorization), quoteId: requireUuid(quoteId), authorization },
        await fetchPixabayPicture(dependencies.pixabay, pixabayId),
      );
    },

    async readImage(cookieHeader, quoteId, imageId) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.VIEW,
      );
      const stored = await repository.readImage(
        agencyOf(authorization),
        requireUuid(quoteId),
        requireUuid(imageId),
        authorization,
      );
      if (stored === null) return null;
      const bytes = await requireStore(dependencies.fileStore).read(stored.file);
      return { mime: stored.record.mime, bytes };
    },

    async updateImage(cookieHeader, quoteId, imageId, input) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      const key = requireUuid(quoteId);
      const image = requireUuid(imageId);
      const agencyId = agencyOf(authorization);
      const stored = await repository.readImage(agencyId, key, image, authorization);
      if (stored === null) throw new QuoteNotFoundError();
      const current = stored.record;
      const patch = validateQuoteImagePatch(input.patch, {
        purpose: current.purpose,
        lineId: current.lineId,
        isCover: current.isCover,
        caption: current.caption,
        position: current.position,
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
      if (outcome === "NOT_FOUND") throw new QuoteNotFoundError();
      if (outcome === "LINE_NOT_FOUND") {
        throw new QuoteRuleError(
          "LINE_NOT_FOUND",
          "A linha indicada não pertence a este orçamento",
        );
      }
      if (outcome === "INVALID") {
        throw new QuoteRuleError(
          "INVALID_IMAGE_PATCH",
          "Só uma imagem para a proposta pode ser a capa",
        );
      }
      if (outcome !== "UPDATED") throw new Error(`Unexpected quote image outcome: ${outcome}`);
      const updated = await repository.readImage(agencyId, key, image, authorization);
      if (updated === null) throw new QuoteNotFoundError();
      return updated.record;
    },

    async deleteImage(cookieHeader, quoteId, imageId, expectedLockVersion) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      const key = requireUuid(quoteId);
      const image = requireUuid(imageId);
      const agencyId = agencyOf(authorization);
      const stored = await repository.readImage(agencyId, key, image, authorization);
      if (stored === null) throw new QuoteNotFoundError();
      const outcome = await repository.deleteImage(
        agencyId,
        key,
        image,
        expectedLockVersion ?? stored.record.lockVersion,
        authorization,
      );
      if (outcome === "STALE") throw new QuoteStaleError();
      if (outcome === "NOT_FOUND") throw new QuoteNotFoundError();
      if (outcome !== "DELETED") throw new Error(`Unexpected quote image outcome: ${outcome}`);
      // The row is gone; the file follows. A file that is already missing is not an error.
      await requireStore(dependencies.fileStore).remove(stored.file.storagePath);
    },
  };
};

/** Token-only read of a PROPOSAL picture; the same constant NOT_FOUND for every refusal. */
export const createPublicQuoteImageOperations = (dependencies: {
  readonly repository: Pick<QuoteImageRepository, "readSharedImage">;
  readonly shareTokens: ShareTokenCryptoPort;
  readonly fileStore: DocumentFileStore | null;
}): PublicQuoteImageOperations => ({
  async readPublicImage(token, imageId) {
    if (!isShareTokenShape(token)) throw new QuoteNotFoundError();
    const hash = hashPresentedShareToken(dependencies.shareTokens, token);
    if (hash === null) throw new QuoteNotFoundError();
    if (!isQuoteUuid(imageId)) throw new QuoteNotFoundError();
    const shared = await dependencies.repository.readSharedImage(hash, imageId.toLowerCase());
    if (shared === null) throw new QuoteNotFoundError();
    const bytes = await requireStore(dependencies.fileStore).read(shared.file);
    return { mime: shared.mime, bytes };
  },
});

export * from "./quote-image-ports.js";
