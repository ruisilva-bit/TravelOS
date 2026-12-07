// Staff operations on quote pictures: upload (checked by content, stored encrypted), list, read, change the
// purpose/line/cover/caption/position (optimistic lock per picture) and delete. The customer reads only a
// PROPOSAL picture that the frozen snapshot of the token names (see readPublicQuoteImage). Permissions are checked
// here and again by the persistence adapter, with the same fixed sets.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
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
import {
  DocumentStoreUnavailableError,
  type DocumentFileStore,
  type StoredDocumentFile,
} from "../../documents/domain/document-file.js";
import type { CommonsImageSource } from "../../places/application/place-lookup-operations.js";
import {
  CommonsImportRefusedError,
  normalizeCommonsFileTitle,
} from "../../places/domain/place-lookup.js";
import {
  QUOTE_IMAGE_MAX_BYTES,
  QUOTE_IMAGES_MAX_PER_QUOTE,
  isQuoteUuid,
  checkQuoteImageBytes,
  validateQuoteImagePatch,
  type QuoteImagePatch,
  type QuoteImageRecord,
  type QuoteImageRejection,
} from "../domain/quote-image.js";
import { QuoteNotFoundError, QuoteRuleError, QuoteStaleError } from "../domain/quote-model.js";
import type { QuoteImageAttribution } from "../domain/quote-image-record.js";
import { QUOTE_PERMISSION_REQUIREMENTS } from "./staff-quote-operations.js";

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

export interface StaffQuoteImageOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: QuoteImageRepository;
  /** Null when the document key is missing: uploads and reads answer DOCUMENTS_UNAVAILABLE. */
  readonly fileStore: DocumentFileStore | null;
  readonly newId: () => string;
  /** Wikimedia Commons: the free picture behind a title (resolved server side, never from a client URL). */
  readonly commons: CommonsImageSource;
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

const requireStore = (fileStore: DocumentFileStore | null): DocumentFileStore => {
  if (fileStore === null) throw new DocumentStoreUnavailableError();
  return fileStore;
};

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
      const checked = checkQuoteImageBytes(input.bytes, input.mime);
      if (!checked.ok) throw new QuoteImageRejectedError(checked.reason);
      const store = requireStore(dependencies.fileStore);
      const id = dependencies.newId();
      const file = await store.put(id, input.bytes);
      const outcome = await repository
        .insertImage(
          agencyOf(authorization),
          key,
          { id, file, mime: checked.mime, width: checked.width, height: checked.height },
          authorization,
        )
        .catch(async (error: unknown) => {
          await store.remove(file.storagePath).catch(() => undefined);
          throw error;
        });
      if (outcome === "CREATED") {
        const stored = await repository.readImage(
          agencyOf(authorization),
          key,
          asOpaqueId(id),
          authorization,
        );
        if (stored === null) throw new Error("Quote image insert returned no row");
        return stored.record;
      }
      await store.remove(file.storagePath);
      if (outcome === "NOT_FOUND") return null;
      throw new QuoteRuleError(
        "TOO_MANY_IMAGES",
        `Um orçamento pode ter no máximo ${QUOTE_IMAGES_MAX_PER_QUOTE} imagens`,
      );
    },

    async importFromCommons(cookieHeader, quoteId, fileTitle) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        QUOTE_PERMISSION_REQUIREMENTS.EDIT,
      );
      const key = requireUuid(quoteId);
      const agencyId = agencyOf(authorization);
      const title = normalizeCommonsFileTitle(fileTitle);
      const file = await dependencies.commons.resolve(title);
      if (file === null) throw new CommonsImportRefusedError();
      const bytes = await dependencies.commons.download(file.downloadUrl, QUOTE_IMAGE_MAX_BYTES);
      // The bytes must be the image the file says it is (magic bytes), or nothing is stored.
      const checked = checkQuoteImageBytes(bytes, file.mime);
      if (!checked.ok) throw new QuoteImageRejectedError(checked.reason);
      const store = requireStore(dependencies.fileStore);
      const id = dependencies.newId();
      const stored = await store.put(id, bytes);
      let rowInserted = false;
      try {
        const outcome = await repository.insertImage(
          agencyId,
          key,
          { id, file: stored, mime: checked.mime, width: checked.width, height: checked.height },
          authorization,
        );
        if (outcome === "NOT_FOUND") {
          await store.remove(stored.storagePath);
          return null;
        }
        if (outcome !== "CREATED") {
          throw new QuoteRuleError(
            "TOO_MANY_IMAGES",
            `Um orçamento pode ter no máximo ${QUOTE_IMAGES_MAX_PER_QUOTE} imagens`,
          );
        }
        rowInserted = true;
        const imageKey = asOpaqueId(id);
        const credited = await repository.setAttribution(
          agencyId,
          key,
          imageKey,
          file.attribution,
          authorization,
        );
        if (credited !== "UPDATED") throw new Error(`Unexpected attribution outcome: ${credited}`);
        const created = await repository.readImage(agencyId, key, imageKey, authorization);
        if (created === null) throw new Error("Imported quote image is missing");
        // A picture imported from the picker goes to the proposal; staff place it afterwards.
        const promoted = await repository.updateImage(
          agencyId,
          key,
          imageKey,
          created.record.lockVersion,
          {
            purpose: "PROPOSAL",
            lineId: null,
            isCover: false,
            caption: null,
            position: created.record.position,
          },
          authorization,
        );
        if (promoted !== "UPDATED") throw new Error(`Unexpected update outcome: ${promoted}`);
        const updated = await repository.readImage(agencyId, key, imageKey, authorization);
        if (updated === null) throw new Error("Imported quote image is missing");
        return updated.record;
      } catch (error) {
        // Nothing half-imported stays: the row goes first (with its current version), then the file.
        if (rowInserted) {
          const current = await repository
            .readImage(agencyId, key, asOpaqueId(id), authorization)
            .catch(() => null);
          await repository
            .deleteImage(
              agencyId,
              key,
              asOpaqueId(id),
              current?.record.lockVersion ?? 0n,
              authorization,
            )
            .catch(() => undefined);
        }
        await store.remove(stored.storagePath).catch(() => undefined);
        throw error;
      }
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
