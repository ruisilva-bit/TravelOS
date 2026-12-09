import { Button, Dialog } from "@travelos/design-system";
import { useRef, useState } from "react";

import { adminQuoteImageContentUrl } from "./api.js";
import { GalleryNotices } from "./gallery-notices.js";
import { GalleryItem } from "./quote-gallery-item.js";
import { useImagePasteDrop } from "./use-image-paste-drop.js";
import { GalleryLightbox } from "./quote-gallery-lightbox.js";
import type { QuoteDetail } from "./quote-format.js";
import { IMAGE_MAX_COUNT } from "./use-quote-images.js";
import type { QuoteImage, useQuoteImages } from "./use-quote-images.js";

export type QuoteImages = ReturnType<typeof useQuoteImages>;
export { imageFilesOf } from "./use-image-paste-drop.js";

/**
 * "Imagens e prints": a collapsible panel on both tabs. Ctrl+V pastes pictures anywhere on the
 * page (text pastes are left alone), files can be dropped on the page or picked.
 */
export function QuoteGallery({
  quoteId,
  detail,
  gallery,
  onFindPhotos,
}: {
  readonly quoteId: string;
  readonly detail: QuoteDetail;
  readonly gallery: QuoteImages;
  /** Opens the free-photo search (Wikimedia Commons). */
  readonly onFindPhotos: () => void;
}) {
  const { images, uploads, error, upload } = gallery;
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<QuoteImage | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const { fileDrag, status } = useImagePasteDrop(upload, () => setOpen(true));

  const sent = detail.quote.state === "SENT";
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
    <section className="qg" aria-label="Imagens e prints">
      <button
        type="button"
        className="qg-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {`Imagens e prints (${String(images.length)})`}
      </button>
      {fileDrag ? <div className="qg-drop">Largue as imagens aqui</div> : null}
      <GalleryNotices
        status={status}
        error={error}
        uploads={uploads}
        onDismiss={gallery.dismissUpload}
      />
      {open ? (
        <div className="qg-panel">
          <div className="qg-toolbar">
            <Button onClick={() => picker.current?.click()}>Adicionar imagens</Button>
            <Button onClick={onFindPhotos}>Procurar fotos livres</Button>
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
              {String(IMAGE_MAX_COUNT)}. Os prints são internos: só vão para a proposta se marcar
              «Usar na proposta».
            </p>
          </div>
          {images.length === 0 && uploads.length === 0 ? (
            <p className="pe-hint">Ainda não há imagens neste orçamento.</p>
          ) : (
            <ul className="qg-grid" aria-label="Imagens do orçamento">
              {images.map((image, index) => (
                <GalleryItem
                  key={image.id}
                  contentUrl={adminQuoteImageContentUrl(quoteId, image.id)}
                  image={image}
                  index={index}
                  dragging={dragId === image.id}
                  onOpen={() => setViewing(index)}
                  onPatch={(change) => void gallery.patch(image.id, change)}
                  onDelete={() => setDeleting(image)}
                  onDragStart={() => setDragId(image.id)}
                  onDragEnd={() => setDragId(null)}
                  onDropHere={() => {
                    if (dragId !== null && dragId !== image.id) void gallery.move(dragId, index);
                    setDragId(null);
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {viewing === null ? null : (
        <GalleryLightbox
          contentUrl={(id) => adminQuoteImageContentUrl(quoteId, id)}
          images={images}
          quote={{ lines: detail.lines, sent }}
          index={viewing}
          paused={deleting !== null}
          onIndex={setViewing}
          onClose={() => setViewing(null)}
          onPatch={(id, change) => void gallery.patch(id, change)}
          onAskDelete={setDeleting}
        />
      )}
      <Dialog
        open={deleting !== null}
        tone="danger"
        title="Apagar esta imagem?"
        description="A imagem é removida do orçamento e da proposta. Não se pode desfazer."
        confirmLabel="Apagar imagem"
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
      />
    </section>
  );
}
