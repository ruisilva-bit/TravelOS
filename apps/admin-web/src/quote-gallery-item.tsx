import { MenuButton } from "@travelos/design-system";
import type { DragEvent } from "react";

import type { CatalogImage } from "./catalog/use-catalog-images.js";
import { useContentBlobUrl } from "./quote-image-blob.js";
import type { ImagePatch, QuoteImage } from "./use-quote-images.js";

/** A picture of a quote (purpose, cover, line) or of a catalog item (caption and position only). */
export type GalleryImage = QuoteImage | CatalogImage;

export interface GalleryItemProps {
  /** Same-origin address of the picture bytes. */
  readonly contentUrl: string;
  readonly image: GalleryImage;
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

/**
 * A compact tile: thumbnail, a ⋯ menu and, for a quote picture, corner badges and a "use in proposal" tick.
 * Only the thumbnail drags.
 */
export function GalleryItem({
  contentUrl,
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
  const url = useContentBlobUrl(contentUrl);
  const quoteImage = "purpose" in image ? image : null;
  const forProposal = quoteImage?.purpose === "PROPOSAL";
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
      {quoteImage === null ? null : (
        <>
          <span className="qg-badges">
            <span className={forProposal ? "qg-badge qg-badge--proposal" : "qg-badge"}>
              {forProposal ? "Na proposta" : "Print de referência (interno)"}
            </span>
            {quoteImage?.isCover ? <span className="qg-badge qg-badge--cover">Capa</span> : null}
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
        </>
      )}
      <span className="qg-more">
        <MenuButton
          label={`Mais ações: ${label}`}
          items={[
            ...(quoteImage === null
              ? []
              : [
                  {
                    key: "cover",
                    label: quoteImage.isCover ? "Tirar de capa" : "Usar como capa",
                    disabled: !forProposal,
                    onSelect: () => onPatch({ isCover: !quoteImage.isCover }),
                  },
                  { key: "line", label: "Linha…", onSelect: onOpen },
                ]),
            { key: "caption", label: "Legenda…", onSelect: onOpen },
            { key: "delete", label: "Apagar", tone: "danger" as const, onSelect: onDelete },
          ]}
        >
          ⋯
        </MenuButton>
      </span>
    </li>
  );
}
