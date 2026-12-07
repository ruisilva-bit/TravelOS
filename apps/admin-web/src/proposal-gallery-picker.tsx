import { Button, Select } from "@travelos/design-system";
import { useState } from "react";

import { useImageBlobUrl } from "./quote-image-blob.js";
import type { QuoteImage } from "./use-quote-images.js";

function Thumb({
  quoteId,
  image,
  disabled,
  onRemove,
}: {
  readonly quoteId: string;
  readonly image: QuoteImage;
  readonly disabled: boolean;
  readonly onRemove: () => void;
}) {
  const url = useImageBlobUrl(quoteId, image.id);
  return (
    <li className="pg-thumb">
      {url === null ? (
        <span className="pe-hint">…</span>
      ) : (
        <img src={url} alt={image.caption ?? "Imagem da galeria"} />
      )}
      {disabled ? null : (
        <Button
          variant="ghost"
          aria-label={`Tirar imagem ${image.caption ?? image.id.slice(0, 8)}`}
          onClick={onRemove}
        >
          Tirar
        </Button>
      )}
    </li>
  );
}

/** Chooses pictures of the gallery that are marked for the proposal (the gallery decides which are). */
export function ProposalGalleryPicker({
  quoteId,
  label,
  gallery,
  selected,
  disabled,
  onPick,
  onRemove,
}: {
  readonly quoteId: string;
  readonly label: string;
  readonly gallery: readonly QuoteImage[];
  readonly selected: readonly QuoteImage[];
  readonly disabled: boolean;
  readonly onPick: (image: QuoteImage) => void;
  readonly onRemove: (image: QuoteImage) => void;
}) {
  const chosen = new Set(selected.map((image) => image.id));
  const [choice, setChoice] = useState("");
  const options = gallery.filter((image) => image.purpose === "PROPOSAL" && !chosen.has(image.id));
  const picked = options.find((entry) => entry.id === choice);
  return (
    <div className="pg">
      {selected.length > 0 ? (
        <ul className="pg-list" aria-label={label}>
          {selected.map((image) => (
            <Thumb
              key={image.id}
              quoteId={quoteId}
              image={image}
              disabled={disabled}
              onRemove={() => onRemove(image)}
            />
          ))}
        </ul>
      ) : null}
      {disabled ? null : (
        <div className="pg-add">
          <Select
            label={`${label} (da galeria)`}
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
          >
            <option value="">
              {options.length === 0
                ? "Sem imagens marcadas «Usar na proposta»"
                : "Escolher da galeria…"}
            </option>
            {options.map((image) => (
              <option key={image.id} value={image.id}>
                {image.caption ?? `Imagem ${String(gallery.indexOf(image) + 1)}`}
              </option>
            ))}
          </Select>
          <Button
            disabled={picked === undefined}
            aria-label={`Usar imagem escolhida: ${label}`}
            onClick={() => {
              if (picked === undefined) return;
              setChoice("");
              onPick(picked);
            }}
          >
            Usar
          </Button>
        </div>
      )}
    </div>
  );
}
