import { useMemo } from "react";

import {
  deleteAdminQuoteImage,
  listAdminQuoteImages,
  updateAdminQuoteImage,
  uploadAdminQuoteImage,
} from "./api.js";
import { useImageList, type ImageListApi } from "./use-image-list.js";

export { IMAGE_MAX_BYTES, fileProblem, type UploadItem } from "./use-image-list.js";

export type QuoteImage = Awaited<ReturnType<typeof listAdminQuoteImages>>[number];
export type ImagePatch = Parameters<typeof updateAdminQuoteImage>[2] extends infer P
  ? Omit<P, "expectedLockVersion">
  : never;

export const IMAGE_MAX_COUNT = 60;

/** Pictures of one quote: list, upload (with per-file progress), patch, delete and reorder. */
export function useQuoteImages(quoteId: string, onAuthenticationRequired: () => void) {
  const api = useMemo<ImageListApi<QuoteImage, ImagePatch>>(
    () => ({
      key: quoteId,
      max: IMAGE_MAX_COUNT,
      limitMessage: `Limite de ${String(IMAGE_MAX_COUNT)} imagens por orçamento atingido.`,
      list: () => listAdminQuoteImages(quoteId),
      upload: (file) => uploadAdminQuoteImage(quoteId, file),
      update: (id, input) => updateAdminQuoteImage(quoteId, id, input),
      remove: (id, expected) => deleteAdminQuoteImage(quoteId, id, expected),
      // A new cover takes the cover from the previous one (their lock versions moved).
      merge: (list, updated, change) =>
        list.map((image) =>
          image.id === updated.id
            ? updated
            : change.isCover === true && image.isCover
              ? { ...image, isCover: false }
              : image,
        ),
      reloadAfter: (change) => change.isCover === true,
    }),
    [quoteId],
  );
  return useImageList(api, onAuthenticationRequired);
}
