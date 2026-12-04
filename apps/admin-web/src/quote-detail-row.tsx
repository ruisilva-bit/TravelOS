import { useState } from "react";

import type { QuoteLine } from "./quote-format.js";

const IATA = /^[A-Z]{3}$/u;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

type TextField =
  | "fromIata"
  | "toIata"
  | "departTime"
  | "arriveTime"
  | "carrier"
  | "flightNumber"
  | "baggage"
  | "roomType"
  | "boardBasis"
  | "location"
  | "imageUrl"
  | "internalNote";

/** Returns an error message, or null when the (already trimmed) text is fine. */
const check = (field: TextField, text: string): string | null => {
  if (text === "") return null;
  if ((field === "fromIata" || field === "toIata") && !IATA.test(text))
    return "Use 3 letras maiúsculas, por exemplo LIS.";
  if ((field === "departTime" || field === "arriveTime") && !TIME.test(text))
    return "Use o formato 14:30.";
  if (field === "imageUrl" && !text.startsWith("https://"))
    return "O endereço da imagem tem de começar por https://.";
  return null;
};

function DetailField({
  line,
  field,
  label,
  upper,
  disabled,
  wide,
  onPatch,
}: {
  readonly line: QuoteLine;
  readonly field: TextField;
  readonly label: string;
  readonly upper?: boolean;
  readonly disabled: boolean;
  readonly wide?: boolean;
  readonly onPatch: (patch: Partial<QuoteLine>) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stored = line[field] ?? "";
  const commit = (): void => {
    if (draft === null) return;
    const text = draft.trim();
    const problem = check(field, text);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setDraft(null);
    setError(null);
    if (text !== stored) onPatch({ [field]: text === "" ? null : text });
  };
  return (
    <label className="q-detail" data-wide={wide ? "true" : undefined}>
      <span className="q-detail__label">{label}</span>
      <input
        className="q-detail__input"
        aria-label={`${label}: ${line.service}`}
        aria-invalid={error === null ? undefined : true}
        value={draft ?? stored}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) =>
          setDraft(upper ? event.target.value.toUpperCase() : event.target.value)
        }
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            setDraft(null);
            setError(null);
          }
        }}
      />
      {error === null ? null : (
        <span className="q-detail__error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export interface QuoteDetailRowProps {
  readonly line: QuoteLine;
  readonly columns: number;
  readonly editable: boolean;
  readonly onPatch: (patch: Partial<QuoteLine>) => void;
}

/** Flight or hotel details, image, visibility and internal note, right under their line. Every field saves by itself. */
export function QuoteDetailRow({ line, columns, editable, onPatch }: QuoteDetailRowProps) {
  const field = (
    name: TextField,
    label: string,
    extra: { upper?: boolean; wide?: boolean } = {},
  ) => (
    <DetailField
      key={name}
      line={line}
      field={name}
      label={label}
      disabled={!editable}
      onPatch={onPatch}
      {...extra}
    />
  );
  return (
    <tr role="row" className="q-details" data-details-for={line.id}>
      <td role="gridcell" colSpan={columns} aria-label={`Detalhes de ${line.service}`}>
        <div className="q-details__grid">
          {line.category === "FLIGHT" ? (
            <>
              {field("fromIata", "De (IATA)", { upper: true })}
              {field("toIata", "Para (IATA)", { upper: true })}
              {field("departTime", "Partida")}
              {field("arriveTime", "Chegada")}
              {field("carrier", "Companhia")}
              {field("flightNumber", "Voo")}
              {field("baggage", "Bagagem")}
            </>
          ) : null}
          {line.category === "ACCOMMODATION" ? (
            <>
              {field("roomType", "Quarto")}
              {field("boardBasis", "Regime")}
              {field("location", "Localização")}
            </>
          ) : null}
          {field("imageUrl", "Imagem (https)", { wide: true })}
          {field("internalNote", "Nota interna", { wide: true })}
          <label className="q-detail q-detail--check">
            <input
              type="checkbox"
              checked={line.customerVisible}
              disabled={!editable}
              aria-label={`Visível ao cliente: ${line.service}`}
              onChange={(event) => onPatch({ customerVisible: event.target.checked })}
            />
            <span>Visível ao cliente</span>
          </label>
        </div>
      </td>
    </tr>
  );
}
