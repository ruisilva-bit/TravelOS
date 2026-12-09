import { useMemo } from "react";

import {
  deleteAdminCatalogImage,
  listAdminCatalogImages,
  updateAdminCatalogImage,
  uploadAdminCatalogImage,
} from "../api.js";
import { useImageList, type ImageListApi } from "../use-image-list.js";

export type CatalogImage = Awaited<ReturnType<typeof listAdminCatalogImages>>[number];
export type CatalogImagePatch = Parameters<typeof updateAdminCatalogImage>[2] extends infer P
  ? Omit<P, "expectedLockVersion">
  : never;

export const CATALOG_IMAGE_MAX_COUNT = 12;

/** Pictures of one catalog item (at most 12): the same list behaviour as the quote gallery. */
export function useCatalogImages(itemId: string, onAuthenticationRequired: () => void) {
  const api = useMemo<ImageListApi<CatalogImage, CatalogImagePatch>>(
    () => ({
      key: itemId,
      max: CATALOG_IMAGE_MAX_COUNT,
      limitMessage: `Limite de ${String(CATALOG_IMAGE_MAX_COUNT)} imagens por item do catálogo atingido.`,
      list: () => listAdminCatalogImages(itemId),
      upload: (file) => uploadAdminCatalogImage(itemId, file),
      update: (id, input) => updateAdminCatalogImage(itemId, id, input),
      remove: (id, expected) => deleteAdminCatalogImage(itemId, id, expected),
    }),
    [itemId],
  );
  return useImageList(api, onAuthenticationRequired);
}
