// Stores one checked picture for a catalog item: the encrypted file, then the row, then the record is read back.
// Nothing half-done stays: when a step fails the row (if it was inserted) and the file are removed again.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { DocumentFileStore } from "../../documents/domain/document-file.js";
import { requireStore, type CheckedPicture } from "../../quotes/application/quote-image-storage.js";
import { QuoteRuleError } from "../../quotes/domain/quote-model.js";
import type { QuoteImageAttribution } from "../../quotes/domain/quote-image.js";
import { CATALOG_IMAGES_MAX_PER_ITEM, type CatalogImageRecord } from "../domain/catalog-image.js";
import type { CatalogImageRepository } from "./catalog-image-ports.js";

export const tooManyCatalogImages = (): QuoteRuleError =>
  new QuoteRuleError(
    "TOO_MANY_IMAGES",
    `Um item do catálogo pode ter no máximo ${CATALOG_IMAGES_MAX_PER_ITEM} imagens`,
  );

/** Returns the stored record, or null when the item does not exist. Throws QuoteRuleError(TOO_MANY_IMAGES) at 12. */
export const storeCatalogPicture = async (
  dependencies: {
    readonly repository: CatalogImageRepository;
    readonly fileStore: DocumentFileStore | null;
    readonly newId: () => string;
  },
  target: {
    readonly agencyId: OpaqueId;
    readonly itemId: OpaqueId;
    readonly authorization: StaffAuthorizationOperationProof;
  },
  picture: CheckedPicture,
  extras: { readonly caption: string | null; readonly attribution: QuoteImageAttribution | null },
): Promise<CatalogImageRecord | null> => {
  const { repository } = dependencies;
  const { agencyId, itemId, authorization } = target;
  const store = requireStore(dependencies.fileStore);
  const id = dependencies.newId();
  const imageId = asOpaqueId(id);
  const file = await store.put(id, picture.bytes);
  let rowInserted = false;
  try {
    const outcome = await repository.insertImage(
      agencyId,
      itemId,
      {
        id,
        file,
        mime: picture.mime,
        width: picture.width,
        height: picture.height,
        caption: extras.caption,
        attribution: extras.attribution,
      },
      authorization,
    );
    if (outcome === "NOT_FOUND") {
      await store.remove(file.storagePath);
      return null;
    }
    if (outcome !== "CREATED") throw tooManyCatalogImages();
    rowInserted = true;
    const stored = await repository.readImage(agencyId, itemId, imageId, authorization);
    if (stored === null) throw new Error("Catalog image insert returned no row");
    return stored.record;
  } catch (error) {
    if (rowInserted) {
      const current = await repository
        .readImage(agencyId, itemId, imageId, authorization)
        .catch(() => null);
      await repository
        .deleteImage(agencyId, itemId, imageId, current?.record.lockVersion ?? 0n, authorization)
        .catch(() => undefined);
    }
    await store.remove(file.storagePath).catch(() => undefined);
    throw error;
  }
};
