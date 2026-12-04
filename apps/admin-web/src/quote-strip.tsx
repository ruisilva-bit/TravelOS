import { NumberStepper } from "@travelos/design-system";
import { useState } from "react";

import { isoToEditable, parseDateInput } from "./grid/index.js";
import type { HeaderPatch, QuoteDetail } from "./quote-format.js";

function StripField({
  label,
  value,
  kind = "text",
  reference,
  disabled,
  className,
  maxLength,
  onCommit,
}: {
  readonly label: string;
  readonly value: string;
  readonly kind?: "text" | "date";
  readonly reference?: string | null;
  readonly disabled: boolean;
  readonly className?: string;
  readonly maxLength?: number;
  /** Receives the text (trimmed) or, for dates, the ISO date or "" when cleared. */
  readonly onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const shown = draft ?? (kind === "date" && value !== "" ? isoToEditable(value) : value);
  const commit = (): void => {
    if (draft === null) return;
    if (kind === "date") {
      const parsed = parseDateInput(draft, reference ?? null);
      if (parsed === null) {
        setInvalid(true);
        return;
      }
      setDraft(null);
      setInvalid(false);
      if (parsed !== value) onCommit(parsed);
      return;
    }
    setDraft(null);
    if (draft.trim() !== value) onCommit(draft.trim());
  };
  return (
    <label className={["q-strip__field", className].filter(Boolean).join(" ")}>
      <span>{label}</span>
      <input
        aria-label={label}
        aria-invalid={invalid ? true : undefined}
        value={shown}
        disabled={disabled}
        maxLength={maxLength}
        placeholder={kind === "date" ? "dd/mm/aaaa" : undefined}
        autoComplete="off"
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          commit();
          if (invalid) {
            setDraft(null);
            setInvalid(false);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            setDraft(null);
            setInvalid(false);
          }
        }}
      />
    </label>
  );
}

export interface QuoteStripProps {
  readonly detail: QuoteDetail;
  readonly editable: boolean;
  readonly saveStatus: string;
  readonly onPatchHeader: (patch: HeaderPatch) => void;
  /** The start date changed: the editor may offer to move the service dates too. */
  readonly onStartDate: (startDate: string | null) => void;
}

/** One compact strip: title, destination, dates, travellers and validity, all editable in place. */
export function QuoteStrip({
  detail,
  editable,
  saveStatus,
  onPatchHeader,
  onStartDate,
}: QuoteStripProps) {
  const { quote } = detail;
  const nullable = (value: string): string | null => (value === "" ? null : value);
  return (
    <section className="q-strip" aria-label="Dados do orçamento">
      <StripField
        className="q-strip__title"
        label="Título"
        value={quote.title}
        disabled={!editable}
        maxLength={200}
        onCommit={(value) => value !== "" && onPatchHeader({ title: value })}
      />
      <StripField
        className="q-strip__destination"
        label="Destino"
        value={quote.destination ?? ""}
        disabled={!editable}
        maxLength={200}
        onCommit={(value) => onPatchHeader({ destination: nullable(value) })}
      />
      <StripField
        kind="date"
        label="Partida"
        value={quote.startDate ?? ""}
        reference={quote.startDate}
        disabled={!editable}
        onCommit={(value) => onStartDate(nullable(value))}
      />
      <StripField
        kind="date"
        label="Regresso"
        value={quote.endDate ?? ""}
        reference={quote.startDate}
        disabled={!editable}
        onCommit={(value) => onPatchHeader({ endDate: nullable(value) })}
      />
      <NumberStepper
        label="Adultos"
        min={1}
        max={50}
        value={quote.adults}
        disabled={!editable}
        onChange={(adults) => onPatchHeader({ adults })}
      />
      <NumberStepper
        label="Crianças"
        min={0}
        max={50}
        value={quote.children}
        disabled={!editable}
        onChange={(children) => onPatchHeader({ children })}
      />
      <StripField
        kind="date"
        label="Válido até"
        value={quote.validUntil}
        reference={quote.startDate}
        disabled={!editable}
        onCommit={(value) => value !== "" && onPatchHeader({ validUntil: value })}
      />
      <p className="q-strip__meta">
        <a href={`#/clientes/${encodeURIComponent(quote.customerId)}`}>
          {quote.customerDisplayName}
        </a>
        <a href={`#/leads/${encodeURIComponent(quote.leadId)}`}>Ver pedido</a>
        <span className="q-strip__status" role="status" aria-live="polite">
          {saveStatus}
        </span>
      </p>
    </section>
  );
}
