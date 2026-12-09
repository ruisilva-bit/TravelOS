import { Button, Dialog } from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";

import {
  adminCatalogImageContentUrl,
  importAdminCommonsCatalogImage,
  importAdminPixabayCatalogImage,
} from "../api.js";
import { GalleryNotices } from "../gallery-notices.js";
import { PhotosDialog } from "../places/photos-dialog.js";
import { GalleryItem } from "../quote-gallery-item.js";
import { GalleryLightbox } from "../quote-gallery-lightbox.js";
import { useImagePasteDrop } from "../use-image-paste-drop.js";
import { CATALOG_IMAGE_MAX_COUNT, useCatalogImages } from "./use-catalog-images.js";
import type { CatalogImage } from "./use-catalog-images.js";

/** First picture and count, as the catalog list knows them (see CatalogItem.firstImageId). */
export const signatureOf = (images: readonly { readonly id: string }[]): string =>
  `${String(images.length)}:${images[0]?.id ?? ""}`;

/**
 * "Imagens" of a catalog item (at most 12): the same interactions as the quote gallery (Ctrl+V of a picture,
 * drop, file picker, thumbnails, large view with caption, delete, drag to reorder). They are copied into a quote
 * when the item is used there.
 */
export function CatalogImagesSection({
  itemId,
  query,
  known,
  onAuthenticationRequired,
  onChanged,
}: {
  readonly itemId: string;
  /** Default text of the free-photo search (the service name). */
  readonly query: string;
  /** What the list knows (first picture and count), to tell when the pictures changed. */
  readonly known: string;
  readonly onAuthenticationRequired: () => void;
  /** Called when the pictures differ from what the list knows, so it can show the new first picture. */
  readonly onChanged: () => void;
}) {
  const gallery = useCatalogImages(itemId, onAuthenticationRequired);
  const { images, uploads, error, upload } = gallery;
  const [viewing, setViewing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<CatalogImage | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const { fileDrag, status } = useImagePasteDrop(upload);
  const signature = signatureOf(images);
  useEffect(() => {
    if (signature !== known) onChanged();
  }, [signature, known, onChanged]);

  const confirmDelete = (): void => {
    const target = deleting;
    setDeleting(null);
    if (target === null) return;
    setViewing((current) =>
      current === null ? null : images.length <= 1 ? null : Math.min(current, images.length - 2),
    );
    void gallery.remove(target.id);
  };

  return (
    <section className="qg cat-images" aria-label="Imagens do item">
      <h3 className="cat-images__title">{`Imagens (${String(images.length)})`}</h3>
      {fileDrag ? <div className="qg-drop">Largue as imagens aqui</div> : null}
      <GalleryNotices
        status={status}
        error={error}
        uploads={uploads}
        onDismiss={gallery.dismissUpload}
      />
      <div className="qg-panel cat-images__panel">
        <div className="qg-toolbar">
          <Button onClick={() => picker.current?.click()}>Adicionar imagens</Button>
          <Button onClick={() => setFinding(true)}>Procurar fotos livres</Button>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            accept="image/png,image/jpeg,image/webp"
            aria-label="Escolher imagens"
            onChange={(event) => {
              upload(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          <p className="pe-hint">
            Cole com Ctrl+V ou arraste ficheiros para aqui. PNG, JPEG ou WEBP até 10 MB, no máximo{" "}
            {String(CATALOG_IMAGE_MAX_COUNT)}. Quando usar este item num orçamento, as imagens vão
            para a proposta.
          </p>
        </div>
        {images.length === 0 && uploads.length === 0 ? (
          <p className="pe-hint">Ainda não há imagens neste item.</p>
        ) : (
          <ul className="qg-grid" aria-label="Imagens do item">
            {images.map((image, index) => (
              <GalleryItem
                key={image.id}
                contentUrl={adminCatalogImageContentUrl(itemId, image.id)}
                image={image}
                index={index}
                dragging={dragId === image.id}
                onOpen={() => setViewing(index)}
                onPatch={(change) => void gallery.patch(image.id, change)}
                onDelete={() => setDeleting(image)}
                onDragStart={() => setDragId(image.id)}
                onDragEnd={() => setDragId(null)}
                onDropHere={() => {
                  if (dragId !== null && dragId !== image.id) {
                    void gallery.move(dragId, index);
                  }
                  setDragId(null);
                }}
              />
            ))}
          </ul>
        )}
      </div>
      {viewing === null ? null : (
        <GalleryLightbox
          contentUrl={(id) => adminCatalogImageContentUrl(itemId, id)}
          images={images}
          index={viewing}
          paused={deleting !== null}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          onPatch={(id, change) => void gallery.patch(id, change)}
          onAskDelete={setDeleting}
        />
      )}
      {finding ? (
        <PhotosDialog
          importCommons={(title) => importAdminCommonsCatalogImage(itemId, title)}
          importPixabay={(id) => importAdminPixabayCatalogImage(itemId, id)}
          initialQuery={query}
          limitMessage="Limite de 12 imagens por item do catálogo atingido."
          onClose={() => setFinding(false)}
          onAuthenticationRequired={onAuthenticationRequired}
          onImported={() => void gallery.reload()}
        />
      ) : null}
      <Dialog
        open={deleting !== null}
        tone="danger"
        title="Apagar esta imagem?"
        description="A imagem é removida do catálogo. Os orçamentos que já a usam não mudam."
        confirmLabel="Apagar imagem"
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
      />
    </section>
  );
}
