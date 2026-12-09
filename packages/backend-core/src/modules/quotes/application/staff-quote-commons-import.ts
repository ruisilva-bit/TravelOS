// "Importar do Commons": a free Wikimedia Commons picture becomes a PROPOSAL picture of the quote, with its credits.
// The file is resolved on the server from the title (never from a client URL), downloaded from the Wikimedia
// upload host only, and its type is taken from its own bytes (a thumbnail of a WebP original may be a PNG).

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { CommonsImageSource } from "../../places/application/place-lookup-operations.js";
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

/** The checked bytes and credits of the free Commons picture behind a title (nothing is stored). */
export const fetchCommonsPicture = async (
  commons: CommonsImageSource,
  rawTitle: unknown,
): Promise<{ readonly picture: CheckedPicture; readonly attribution: QuoteImageAttribution }> => {
  const title = normalizeCommonsFileTitle(rawTitle);
  const file = await commons.resolve(title);
  if (file === null) throw new CommonsImportRefusedError();
  const bytes = await commons.download(file.downloadUrl, QUOTE_IMAGE_MAX_BYTES);
  // Magic bytes decide the type; the declared one is not trusted.
  const checked = checkQuoteImageBytes(bytes, null);
  if (!checked.ok) throw new QuoteImageRejectedError(checked.reason);
  return {
    picture: { bytes, mime: checked.mime, width: checked.width, height: checked.height },
    attribution: file.attribution,
  };
};

export const importCommonsPicture = async (
  dependencies: {
    readonly repository: QuoteImageRepository;
    readonly fileStore: DocumentFileStore | null;
    readonly newId: () => string;
    readonly commons: CommonsImageSource;
  },
  target: {
    readonly agencyId: OpaqueId;
    readonly quoteId: OpaqueId;
    readonly authorization: StaffAuthorizationOperationProof;
  },
  rawTitle: unknown,
): Promise<QuoteImageRecord | null> => {
  const { repository, commons } = dependencies;
  const { agencyId, quoteId, authorization } = target;
  const { picture, attribution } = await fetchCommonsPicture(commons, rawTitle);
  requireStore(dependencies.fileStore);
  return storeCheckedPicture(dependencies, target, picture, async (imageId) => {
    const credited = await repository.setAttribution(
      agencyId,
      quoteId,
      imageId,
      attribution,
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
