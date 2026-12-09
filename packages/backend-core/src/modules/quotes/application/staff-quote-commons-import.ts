// "Importar do Commons" and "Importar do Pixabay": a free photo becomes a PROPOSAL picture of the quote, with its
// credits. The file is resolved on the server from the title or id (never from a client URL), downloaded from the
// source's own hosts only, and its type is taken from its own bytes (a thumbnail of a WebP original may be a PNG).

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { CommonsImageSource } from "../../places/application/place-lookup-operations.js";
import type { PixabayImageSource } from "../../places/application/pixabay-operations.js";
import {
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  normalizePixabayId,
} from "../../places/domain/pixabay.js";
import {
  CommonsImportRefusedError,
  normalizeCommonsFileTitle,
} from "../../places/domain/place-lookup.js";
import {
  QUOTE_IMAGE_MAX_BYTES,
  checkQuoteImageBytes,
  type QuoteImageAttribution,
  type QuoteImageRecord,
} from "../domain/quote-image.js";
import { requireStore, storeCheckedPicture, type CheckedPicture } from "./quote-image-storage.js";
import { QuoteImageRejectedError, type QuoteImageRepository } from "./quote-image-ports.js";
import type { DocumentFileStore } from "../../documents/domain/document-file.js";

/** A free photo, fetched and checked, with its credits (nothing is stored yet). */
export interface FetchedPicture {
  readonly picture: CheckedPicture;
  readonly attribution: QuoteImageAttribution;
}

/** Magic bytes decide the type; the declared one is not trusted. */
const checked = (bytes: Uint8Array, attribution: QuoteImageAttribution): FetchedPicture => {
  const result = checkQuoteImageBytes(bytes, null);
  if (!result.ok) throw new QuoteImageRejectedError(result.reason);
  return {
    picture: { bytes, mime: result.mime, width: result.width, height: result.height },
    attribution,
  };
};

/** The checked bytes and credits of the free Commons picture behind a title. */
export const fetchCommonsPicture = async (
  commons: CommonsImageSource,
  rawTitle: unknown,
): Promise<FetchedPicture> => {
  const title = normalizeCommonsFileTitle(rawTitle);
  const file = await commons.resolve(title);
  if (file === null) throw new CommonsImportRefusedError();
  return checked(await commons.download(file.downloadUrl, QUOTE_IMAGE_MAX_BYTES), file.attribution);
};

/**
 * The checked bytes and credits of the Pixabay photo behind an id (found again through the API, then its large
 * image is downloaded). Without a configured key the answer is PixabayNotConfiguredError.
 */
export const fetchPixabayPicture = async (
  pixabay: PixabayImageSource | undefined,
  rawId: unknown,
): Promise<FetchedPicture> => {
  if (pixabay === undefined) throw new PixabayNotConfiguredError();
  const file = await pixabay.resolve(normalizePixabayId(rawId));
  if (file === null) throw new PixabayImportRefusedError();
  return checked(await pixabay.download(file.downloadUrl, QUOTE_IMAGE_MAX_BYTES), file.attribution);
};

export interface QuoteImportDependencies {
  readonly repository: QuoteImageRepository;
  readonly fileStore: DocumentFileStore | null;
  readonly newId: () => string;
}

export interface QuoteImportTarget {
  readonly agencyId: OpaqueId;
  readonly quoteId: OpaqueId;
  readonly authorization: StaffAuthorizationOperationProof;
}

/** Stores a fetched photo as a credited PROPOSAL picture. Null when the quote does not exist. */
export const importFetchedPicture = async (
  dependencies: QuoteImportDependencies,
  target: QuoteImportTarget,
  fetched: FetchedPicture,
): Promise<QuoteImageRecord | null> => {
  const { repository } = dependencies;
  const { agencyId, quoteId, authorization } = target;
  requireStore(dependencies.fileStore);
  return storeCheckedPicture(dependencies, target, fetched.picture, async (imageId) => {
    const credited = await repository.setAttribution(
      agencyId,
      quoteId,
      imageId,
      fetched.attribution,
      authorization,
    );
    if (credited !== "UPDATED") throw new Error(`Unexpected attribution outcome: ${credited}`);
    const created = await repository.readImage(agencyId, quoteId, imageId, authorization);
    if (created === null) throw new Error("Imported quote image is missing");
    // A picture imported from the picker goes to the proposal; staff place it afterwards.
    const promoted = await repository.updateImage(
      agencyId,
      quoteId,
      imageId,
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
    const updated = await repository.readImage(
      agencyId,
      quoteId,
      asOpaqueId(imageId),
      authorization,
    );
    if (updated === null) throw new Error("Imported quote image is missing");
    return updated.record;
  });
};
