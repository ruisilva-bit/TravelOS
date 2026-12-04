import { Button, CheckboxField, Select } from "@travelos/design-system";
import { useState } from "react";
import type { DragEvent } from "react";

import { lineLabel } from "./proposal-content.js";
import { useImageBlobUrl } from "./quote-image-blob.js";
import type { QuoteLine } from "./quote-format.js";
import type { ImagePatch, QuoteImage } from "./use-quote-images.js";

export interface GalleryItemProps {
  readonly quoteId: string;
  readonly image: QuoteImage;
  readonly index: number;
  readonly lines: readonly QuoteLine[];
  readonly sent: boolean;
  readonly dragging: boolean;
  readonly onOpen: () => void;
  readonly onPatch: (change: ImagePatch) => void;
  readonly onDelete: () => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
  readonly onDropHere: () => void;
}

/** One picture of the gallery: thumbnail, badge and the controls that decide where it is used. */
export function GalleryItem({
  quoteId,
  image,
  index,
  lines,
  sent,
  dragging,
  onOpen,
  onPatch,
  onDelete,
  onDragStart,
  onDragEnd,
  onDropHere,
}: GalleryItemProps) {
  const url = useImageBlobUrl(quoteId, image.id);
  const [caption, setCaption] = useState<string | null>(null);
  const forProposal = image.purpose === "PROPOSAL";
  const label = `imagem ${String(index + 1)}`;
  const over = (event: DragEvent): void => {
    if (Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
    event.preventDefault();
  };
  return (
    <li
      className={dragging ? "qg-item qg-item--dragging" : "qg-item"}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData("text/plain", image.id);
        event.dataTransfer.effectAllowed = "move";
        onDragStart();
      }}
      onDragEnd={onDragEnd}
      onDragOver={over}
      onDrop={(event) => {
        if (Array.from(event.dataTransfer.types ?? []).includes("Files")) return;
        event.preventDefault();
        onDropHere();
      }}
    >
      <button
        type="button"
        className="qg-thumb"
        aria-label={`Ver ${label} em grande`}
        onClick={onOpen}
      >
        {url === null ? (
          <span>A carregar…</span>
        ) : (
          <img src={url} alt={image.caption ?? `Imagem ${String(index + 1)}`} />
        )}
      </button>
      <span className={forProposal ? "qg-badge qg-badge--proposal" : "qg-badge"}>
        {forProposal ? "Na proposta" : "Print de referência (interno)"}
        {image.isCover ? " · Capa" : ""}
      </span>
      <div className="qg-controls">
        <CheckboxField
          label="Usar na proposta"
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
        {forProposal && sent ? <p className="pe-hint">Fica na próxima versão enviada.</p> : null}
        {forProposal ? (
          <>
            <CheckboxField
              label="Capa"
              checked={image.isCover}
              aria-label={`Capa: ${label}`}
              onChange={(event) => onPatch({ isCover: event.target.checked })}
            />
            <Select
              label="Linha"
              aria-label={`Associar ${label} a uma linha`}
              value={image.lineId ?? ""}
              onChange={(event) =>
                onPatch({ lineId: event.target.value === "" ? null : event.target.value })
              }
            >
              <option value="">Sem linha</option>
              {lines.map((line) => (
                <option key={line.id} value={line.id}>
                  {lineLabel(line)}
                </option>
              ))}
            </Select>
          </>
        ) : null}
        <label className="qg-caption">
          <span className="pe-hint">Legenda</span>
          <input
            className="ds-control"
            aria-label={`Legenda de ${label}`}
            maxLength={200}
            value={caption ?? image.caption ?? ""}
            onChange={(event) => setCaption(event.target.value)}
            onBlur={() => {
              if (caption === null) return;
              const next = caption.trim() === "" ? null : caption.trim();
              setCaption(null);
              if (next !== image.caption) onPatch({ caption: next });
            }}
          />
        </label>
        <Button variant="ghost" aria-label={`Apagar ${label}`} onClick={onDelete}>
          Apagar
        </Button>
      </div>
    </li>
  );
}
