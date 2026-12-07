import { MenuButton } from "@travelos/design-system";
import type { DragEvent } from "react";

import { useImageBlobUrl } from "./quote-image-blob.js";
import type { ImagePatch, QuoteImage } from "./use-quote-images.js";

export interface GalleryItemProps {
  readonly quoteId: string;
  readonly image: QuoteImage;
  readonly index: number;
  readonly dragging: boolean;
  readonly onOpen: () => void;
  readonly onPatch: (change: ImagePatch) => void;
  readonly onDelete: () => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
  readonly onDropHere: () => void;
}

const hasFiles = (event: DragEvent): boolean =>
  Array.from(event.dataTransfer.types ?? []).includes("Files");

/** A compact tile: thumbnail, corner badges, a "use in proposal" tick and a ⋯ menu. Only the thumbnail drags. */
export function GalleryItem({
  quoteId,
  image,
  index,
  dragging,
  onOpen,
  onPatch,
  onDelete,
  onDragStart,
  onDragEnd,
  onDropHere,
}: GalleryItemProps) {
  const url = useImageBlobUrl(quoteId, image.id);
  const forProposal = image.purpose === "PROPOSAL";
  const label = `imagem ${String(index + 1)}`;
  return (
    <li
      className={dragging ? "qg-item qg-item--dragging" : "qg-item"}
      onDragOver={(event) => {
        if (!hasFiles(event)) event.preventDefault();
      }}
      onDrop={(event) => {
        if (hasFiles(event)) return;
        event.preventDefault();
        onDropHere();
      }}
    >
      <button
        type="button"
        className="qg-thumb"
        data-qg-thumb={image.id}
        draggable
        aria-label={`Ver ${label} em grande`}
        onClick={onOpen}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", image.id);
          event.dataTransfer.effectAllowed = "move";
          onDragStart();
        }}
        onDragEnd={onDragEnd}
      >
        {url === null ? (
          <span>…</span>
        ) : (
          <img src={url} alt={image.caption ?? `Imagem ${String(index + 1)}`} draggable={false} />
        )}
      </button>
      <span className="qg-badges">
        <span className={forProposal ? "qg-badge qg-badge--proposal" : "qg-badge"}>
          {forProposal ? "Na proposta" : "Print de referência (interno)"}
        </span>
        {image.isCover ? <span className="qg-badge qg-badge--cover">Capa</span> : null}
      </span>
      <label className="qg-use" title="Usar na proposta">
        <input
          type="checkbox"
          checked={forProposal}
          aria-label={`Usar na proposta: ${label}`}
          onChange={(event) =>
            onPatch(
              event.target.checked
                ? { purpose: "PROPOSAL" }
                : { purpose: "REFERENCE", isCover: false },
            )
          }
        />
      </label>
      <span className="qg-more">
        <MenuButton
          label={`Mais ações: ${label}`}
          items={[
            {
              key: "cover",
              label: image.isCover ? "Tirar de capa" : "Usar como capa",
              disabled: !forProposal,
              onSelect: () => onPatch({ isCover: !image.isCover }),
            },
            { key: "line", label: "Linha…", onSelect: onOpen },
            { key: "caption", label: "Legenda…", onSelect: onOpen },
            { key: "delete", label: "Apagar", tone: "danger", onSelect: onDelete },
          ]}
        >
          ⋯
        </MenuButton>
      </span>
    </li>
  );
}
