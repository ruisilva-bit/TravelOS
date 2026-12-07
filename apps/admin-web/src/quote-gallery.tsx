import { Button, Dialog } from "@travelos/design-system";
import { useLayoutEffect, useRef, useState } from "react";

import { GalleryItem } from "./quote-gallery-item.js";
import { GalleryLightbox } from "./quote-gallery-lightbox.js";
import type { QuoteDetail } from "./quote-format.js";
import { IMAGE_MAX_COUNT } from "./use-quote-images.js";
import type { QuoteImage, useQuoteImages } from "./use-quote-images.js";

export type QuoteImages = ReturnType<typeof useQuoteImages>;

/** Image files carried by a paste or a drop (clipboard items first, then plain files). */
export const imageFilesOf = (data: DataTransfer | null): File[] => {
  if (data === null) return [];
  const fromItems = Array.from(data.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  if (fromItems.length > 0) return fromItems;
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith("image/"));
};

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
  const [fileDrag, setFileDrag] = useState(false);
  const [status, setStatus] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const uploadRef = useRef(upload);
  uploadRef.current = upload;

  useLayoutEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const data = event.clipboardData;
      const files = imageFilesOf(data);
      if (files.length === 0) return;
      // Text on the clipboard (a copied cell, a copied web picture with its markup): the normal paste wins.
      const text = `${data?.getData("text/plain") ?? ""}${data?.getData("text/html") ?? ""}`;
      if (text.trim() !== "") return;
      event.preventDefault();
      setStatus(files.length === 1 ? "Imagem colada." : `${String(files.length)} imagens coladas.`);
      uploadRef.current(files);
    };
    const hasFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    let depth = 0;
    const onEnter = (event: DragEvent): void => {
      if (hasFiles(event)) depth += 1;
    };
    const onOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setFileDrag(true);
    };
    const onLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 || event.relatedTarget === null) setFileDrag(false);
    };
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setFileDrag(false);
      setOpen(true);
      uploadRef.current(Array.from(event.dataTransfer?.files ?? []));
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("dragenter", onEnter);
    document.addEventListener("dragover", onOver);
    document.addEventListener("dragleave", onLeave);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("dragenter", onEnter);
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("dragleave", onLeave);
      document.removeEventListener("drop", onDrop);
    };
  }, []);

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
      <p className="qg-status" role="status" aria-live="polite">
        {status}
      </p>
      {error === null ? null : (
        <p className="qg-error" role="alert">
          {error}
        </p>
      )}
      {uploads.length > 0 ? (
        <ul className="qg-uploads" aria-label="Envios em curso">
          {uploads.map((item) => (
            <li key={item.key} className={item.status === "failed" ? "qg-upload--failed" : ""}>
              {item.status === "uploading" ? (
                <span role="status">{`A enviar ${item.name}…`}</span>
              ) : (
                <span role="alert">{item.message}</span>
              )}
              {item.status === "failed" ? (
                <Button variant="ghost" onClick={() => gallery.dismissUpload(item.key)}>
                  Fechar
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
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
                  quoteId={quoteId}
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
          quoteId={quoteId}
          images={images}
          lines={detail.lines}
          sent={sent}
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
