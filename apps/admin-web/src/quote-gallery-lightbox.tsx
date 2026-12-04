import { Button } from "@travelos/design-system";
import { useEffect } from "react";

import { useImageBlobUrl } from "./quote-image-blob.js";
import type { QuoteImage } from "./use-quote-images.js";

/** Large view: arrows move, Esc closes, Delete asks to delete. */
export function GalleryLightbox({
  quoteId,
  images,
  index,
  paused,
  onIndex,
  onClose,
  onAskDelete,
}: {
  readonly quoteId: string;
  readonly images: readonly QuoteImage[];
  readonly index: number;
  /** True while a confirmation is open on top: keys belong to it. */
  readonly paused: boolean;
  readonly onIndex: (index: number) => void;
  readonly onClose: () => void;
  readonly onAskDelete: (image: QuoteImage) => void;
}) {
  const image = images[index];
  const url = useImageBlobUrl(quoteId, image?.id ?? "");
  useEffect(() => {
    if (paused) return;
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target;
      if (target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName))
        return;
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowRight") onIndex(Math.min(index + 1, images.length - 1));
      else if (event.key === "ArrowLeft") onIndex(Math.max(index - 1, 0));
      else if (event.key === "Delete" && image !== undefined) onAskDelete(image);
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [paused, index, images.length, image, onClose, onIndex, onAskDelete]);
  if (image === undefined) return null;
  return (
    <div
      className="qg-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Imagem ${String(index + 1)} de ${String(images.length)}`}
    >
      <div className="qg-lightbox__bar">
        <span>
          {String(index + 1)} / {String(images.length)}
          {image.caption === null ? "" : ` · ${image.caption}`}
        </span>
        <Button onClick={() => onAskDelete(image)}>Apagar</Button>
        <Button onClick={onClose}>Fechar</Button>
      </div>
      <div className="qg-lightbox__stage">
        <Button
          aria-label="Imagem anterior"
          disabled={index === 0}
          onClick={() => onIndex(index - 1)}
        >
          ‹
        </Button>
        {url === null ? (
          <p>A carregar…</p>
        ) : (
          <img src={url} alt={image.caption ?? `Imagem ${String(index + 1)}`} />
        )}
        <Button
          aria-label="Imagem seguinte"
          disabled={index >= images.length - 1}
          onClick={() => onIndex(index + 1)}
        >
          ›
        </Button>
      </div>
    </div>
  );
}
