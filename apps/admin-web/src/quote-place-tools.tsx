import { useToast } from "@travelos/design-system";
import { useState } from "react";

import { importAdminCommonsImage, importAdminPixabayImage } from "./api.js";
import { PhotosDialog } from "./places/photos-dialog.js";
import { HotelSearchDialog, lineTextOfPlace } from "./places/hotel-search-dialog.js";
import type { QuoteDetail, QuoteLine } from "./quote-format.js";
import type { QuoteImages } from "./quote-gallery.js";

interface PhotoRequest {
  readonly query: string;
  readonly auto: boolean;
}

/** Which of the two lookup dialogs is open inside a quote ("Procurar hotel" for a line, "Procurar fotos livres"). */
export function useQuotePlaceTools() {
  const [hotelLine, setHotelLine] = useState<QuoteLine | null>(null);
  const [photos, setPhotos] = useState<PhotoRequest | null>(null);
  return {
    hotelLine,
    photos,
    searchHotel: (line: QuoteLine): void => setHotelLine(line),
    findPhotos: (query: string, auto = false): void => setPhotos({ query, auto }),
    closeHotel: (): void => setHotelLine(null),
    closePhotos: (): void => setPhotos(null),
  };
}

export type QuotePlaceTools = ReturnType<typeof useQuotePlaceTools>;

/** The default text of a photo search: where the trip goes. */
export const photoQueryOf = (detail: QuoteDetail): string =>
  (detail.quote.destination ?? "").trim();

export function QuotePlaceDialogs({
  tools,
  detail,
  gallery,
  onPatchLine,
  onAuthenticationRequired,
}: {
  readonly tools: QuotePlaceTools;
  readonly detail: QuoteDetail;
  readonly gallery: QuoteImages;
  readonly onPatchLine: (line: QuoteLine, patch: Partial<QuoteLine>) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const line = tools.hotelLine;
  return (
    <>
      {line === null ? null : (
        <HotelSearchDialog
          key={line.id}
          mode="line"
          initialQuery={
            line.service.trim().length >= 3 ? line.service.trim() : photoQueryOf(detail)
          }
          onClose={tools.closeHotel}
          onAuthenticationRequired={onAuthenticationRequired}
          onCatalogAdded={(place) => notify(`«${place.name}» adicionado ao catálogo.`, "success")}
          onUseForLine={(place) => onPatchLine(line, lineTextOfPlace(place))}
          onFindPhotos={(place) => tools.findPhotos(place.name, true)}
        />
      )}
      {tools.photos === null ? null : (
        <PhotosDialog
          importCommons={(title) => importAdminCommonsImage(detail.quote.id, title)}
          importPixabay={(id) => importAdminPixabayImage(detail.quote.id, id)}
          initialQuery={tools.photos.query}
          autoSearch={tools.photos.auto}
          onClose={tools.closePhotos}
          onAuthenticationRequired={onAuthenticationRequired}
          onImported={(count) => {
            void gallery.reload();
            notify(
              count === 1
                ? "1 foto adicionada à proposta, com o crédito do autor."
                : `${String(count)} fotos adicionadas à proposta, com o crédito dos autores.`,
              "success",
            );
          }}
        />
      )}
    </>
  );
}
