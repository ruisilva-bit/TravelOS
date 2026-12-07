// Stores one checked picture for a quote: the encrypted file, then the row, then whatever the caller finishes with
// (the upload reads the row back; the Commons import also credits and promotes it). Nothing half-done stays: when
// a step fails the row (if it was inserted) and the file are removed again.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  DocumentStoreUnavailableError,
  type DocumentFileStore,
} from "../../documents/domain/document-file.js";
import { QUOTE_IMAGES_MAX_PER_QUOTE } from "../domain/quote-image.js";
import { QuoteRuleError } from "../domain/quote-model.js";
import type { QuoteImageRepository } from "./quote-image-ports.js";

export const requireStore = (fileStore: DocumentFileStore | null): DocumentFileStore => {
  if (fileStore === null) throw new DocumentStoreUnavailableError();
  return fileStore;
};

/** The picture bytes as checked by checkQuoteImageBytes (mime and size come from the bytes themselves). */
export interface CheckedPicture {
  readonly bytes: Uint8Array;
  readonly mime: "image/png" | "image/jpeg" | "image/webp";
  readonly width: number | null;
  readonly height: number | null;
}

/**
 * Returns what `finish` returns, or null when the quote does not exist. Throws QuoteRuleError(TOO_MANY_IMAGES)
 * when the quote already has the maximum.
 */
export const storeCheckedPicture = async <T>(
  dependencies: {
    readonly repository: QuoteImageRepository;
    readonly fileStore: DocumentFileStore | null;
    readonly newId: () => string;
  },
  target: {
    readonly agencyId: OpaqueId;
    readonly quoteId: OpaqueId;
    readonly authorization: StaffAuthorizationOperationProof;
  },
  picture: CheckedPicture,
  finish: (imageId: OpaqueId) => Promise<T>,
): Promise<T | null> => {
  const { repository } = dependencies;
  const { agencyId, quoteId, authorization } = target;
  const store = requireStore(dependencies.fileStore);
  const id = dependencies.newId();
  const imageId = asOpaqueId(id);
  const file = await store.put(id, picture.bytes);
  let rowInserted = false;
  try {
    const outcome = await repository.insertImage(
      agencyId,
      quoteId,
      { id, file, mime: picture.mime, width: picture.width, height: picture.height },
      authorization,
    );
    if (outcome === "NOT_FOUND") {
      await store.remove(file.storagePath);
      return null;
    }
    if (outcome !== "CREATED") {
      throw new QuoteRuleError(
        "TOO_MANY_IMAGES",
        `Um orçamento pode ter no máximo ${QUOTE_IMAGES_MAX_PER_QUOTE} imagens`,
      );
    }
    rowInserted = true;
    return await finish(imageId);
  } catch (error) {
    if (rowInserted) {
      const current = await repository
        .readImage(agencyId, quoteId, imageId, authorization)
        .catch(() => null);
      await repository
        .deleteImage(agencyId, quoteId, imageId, current?.record.lockVersion ?? 0n, authorization)
        .catch(() => undefined);
    }
    await store.remove(file.storagePath).catch(() => undefined);
    throw error;
  }
};
