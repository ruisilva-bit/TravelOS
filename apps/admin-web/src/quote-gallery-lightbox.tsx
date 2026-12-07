import { Button, CheckboxField, Select, TextField } from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { lineLabel } from "./proposal-content.js";
import { useImageBlobUrl } from "./quote-image-blob.js";
import type { QuoteLine } from "./quote-format.js";
import type { ImagePatch, QuoteImage } from "./use-quote-images.js";

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The credit line of an imported free picture: author, licence and where it comes from. */
function ImageCredit({ image }: { readonly image: QuoteImage }) {
  const credit = image.attribution;
  if (credit === null) return null;
  const licenceUrl = credit.licenceUrl?.startsWith("https://") === true ? credit.licenceUrl : null;
  const sourceUrl = credit.sourceUrl?.startsWith("https://") === true ? credit.sourceUrl : null;
  const link = (url: string | null, text: string) =>
    url === null ? (
      text
    ) : (
      <a href={url} target="_blank" rel="noopener noreferrer">
        {text}
      </a>
    );
  return (
    <p className="pe-hint qg-credit">
      {`Foto: ${credit.author ?? "autor desconhecido"} · `}
      {link(licenceUrl, credit.licence)}
      {sourceUrl === null ? null : <> · {link(sourceUrl, "Fonte")}</>}
    </p>
  );
}

function Details({
  image,
  lines,
  sent,
  onPatch,
}: {
  readonly image: QuoteImage;
  readonly lines: readonly QuoteLine[];
  readonly sent: boolean;
  readonly onPatch: (change: ImagePatch) => void;
}) {
  const [caption, setCaption] = useState<string | null>(null);
  const forProposal = image.purpose === "PROPOSAL";
  return (
    <div className="qg-side">
      <TextField
        label="Legenda"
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
      <CheckboxField
        label="Usar na proposta"
        checked={forProposal}
        onChange={(event) =>
          onPatch(
            event.target.checked
              ? { purpose: "PROPOSAL" }
              : { purpose: "REFERENCE", isCover: false },
          )
        }
      />
      <ImageCredit image={image} />
      {forProposal && sent ? <p className="pe-hint">Fica na próxima versão enviada.</p> : null}
      {forProposal ? (
        <>
          <CheckboxField
            label="Capa"
            checked={image.isCover}
            onChange={(event) => onPatch({ isCover: event.target.checked })}
          />
          <Select
            label="Linha"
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
      ) : (
        <p className="pe-hint">Print de referência (interno): só a agência o vê.</p>
      )}
    </div>
  );
}

/** Large view with a side panel. Focus goes in, Tab stays inside, and Esc returns focus to the thumbnail. */
export function GalleryLightbox({
  quoteId,
  images,
  index,
  lines,
  sent,
  paused,
  onIndex,
  onClose,
  onPatch,
  onAskDelete,
}: {
  readonly quoteId: string;
  readonly images: readonly QuoteImage[];
  readonly index: number;
  readonly lines: readonly QuoteLine[];
  readonly sent: boolean;
  /** True while a confirmation is open on top: keys belong to it. */
  readonly paused: boolean;
  readonly onIndex: (index: number) => void;
  readonly onClose: () => void;
  readonly onPatch: (id: string, change: ImagePatch) => void;
  readonly onAskDelete: (image: QuoteImage) => void;
}) {
  const image = images[index];
  const url = useImageBlobUrl(quoteId, image?.id ?? "");
  const box = useRef<HTMLDivElement>(null);
  const lastId = useRef(image?.id ?? "");
  lastId.current = image?.id ?? lastId.current;

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => {
      const thumb = document.querySelector<HTMLElement>(`[data-qg-thumb="${lastId.current}"]`);
      if (opener?.isConnected === true && opener.tagName !== "BODY") opener.focus();
      else thumb?.focus();
    };
  }, []);

  useEffect(() => {
    if (paused) return;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const target = event.target;
      const tag = target instanceof HTMLElement ? target.tagName : "";
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/u.test(tag)) return;
      if (event.key === "ArrowRight") onIndex(Math.min(index + 1, images.length - 1));
      else if (event.key === "ArrowLeft") onIndex(Math.max(index - 1, 0));
      else if (event.key === "Delete" && image !== undefined) onAskDelete(image);
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [paused, index, images.length, image, onClose, onIndex, onAskDelete]);

  const trap = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "Tab" || box.current === null) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === box.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (image === undefined) return null;
  return (
    <div
      ref={box}
      tabIndex={-1}
      className="qg-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={`Imagem ${String(index + 1)} de ${String(images.length)}`}
      onKeyDown={trap}
    >
      <div className="qg-lightbox__bar">
        <span>
          {String(index + 1)} / {String(images.length)}
        </span>
        <Button onClick={() => onAskDelete(image)}>Apagar</Button>
        <Button onClick={onClose}>Fechar</Button>
      </div>
      <div className="qg-lightbox__body">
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
        <Details
          key={image.id}
          image={image}
          lines={lines}
          sent={sent}
          onPatch={(change) => onPatch(image.id, change)}
        />
      </div>
    </div>
  );
}
