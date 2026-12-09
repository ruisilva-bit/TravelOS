import { useToast } from "@travelos/design-system";
import { useCallback } from "react";

import { addAdminCatalogImagesToQuoteLine, saveAdminQuoteLineToCatalog } from "./api.js";
import { catalogImagesNotices } from "./catalog/catalog-images-notice.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";

/**
 * The pictures of a catalog item follow it into the quote: after a line is made from the item (the answer carries
 * the counts) or the item is picked into an existing line. Reloads the gallery and says what happened in a toast.
 */
export function useCatalogImageFollow(
  quoteId: string,
  reloadGallery: () => Promise<void>,
  onAuthenticationRequired: () => void,
) {
  const { notify } = useToast();
  const onCatalogImages = useCallback(
    (added: number, skipped: number, unavailable: boolean): void => {
      void reloadGallery();
      for (const notice of catalogImagesNotices(added, skipped, unavailable)) {
        notify(notice.text, notice.tone);
      }
    },
    [reloadGallery, notify],
  );
  /** A catalog item was picked into an existing line (nothing to copy when the item has no pictures). */
  const catalogPicked = (line: { id: string }, item: { id: string; imageCount: number }): void => {
    if (item.imageCount === 0) return;
    addAdminCatalogImagesToQuoteLine(quoteId, line.id, item.id).then(
      (copied) =>
        onCatalogImages(copied.imagesAdded, copied.imagesSkipped, copied.imagesUnavailable),
      (failure: unknown) => {
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        else notify(crmErrorMessage(failure), "danger");
      },
    );
  };
  /** "Guardar no catálogo" from a line (its proposal pictures go with it). */
  const saveToCatalog = (line: { id: string }): void => {
    saveAdminQuoteLineToCatalog(quoteId, line.id).then(
      () => notify("Guardado no catálogo.", "success"),
      (failure: unknown) => {
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        else notify(crmErrorMessage(failure), "danger");
      },
    );
  };
  return { onCatalogImages, catalogPicked, saveToCatalog };
}
