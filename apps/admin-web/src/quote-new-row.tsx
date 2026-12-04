import { useState } from "react";
import type { ClipboardEvent, DragEvent } from "react";

import { GridCell, GridRow } from "./grid/index.js";
import type { CommitKey } from "./grid/index.js";
import type { QuoteSection } from "./quote-format.js";
import { PASTE_HINT, looksLikeBlock, parsePastedLines } from "./quote-paste.js";
import type { PastedLine } from "./quote-paste.js";
import type { ColumnId } from "./quote-columns.js";

export interface QuoteNewRowProps {
  readonly rowIndex: number;
  readonly order: readonly ColumnId[];
  readonly currency: string;
  readonly reference: string | null;
  /** Creates the line; resolves to its id (null when the write failed). */
  readonly onCreate: (section: QuoteSection, service: string) => Promise<string | null>;
  readonly onPaste: (section: QuoteSection, lines: readonly PastedLine[]) => Promise<string | null>;
  /** Called once the new line exists, with the key that created it, to place focus. */
  readonly onCreated: (lineId: string, how: CommitKey) => void;
  readonly onDragOver: (event: DragEvent<HTMLTableRowElement>) => void;
}

/**
 * The always-present empty row at the bottom. Typing a service and pressing Enter or Tab creates
 * the line (its category is inferred from the text); pasting several lines creates several.
 */
export function QuoteNewRow({
  rowIndex,
  order,
  currency,
  reference,
  onCreate,
  onPaste,
  onCreated,
  onDragOver,
}: QuoteNewRowProps) {
  const [section, setSection] = useState<QuoteSection>("BASE");
  const [pending, setPending] = useState<string | null>(null);
  const at = (id: ColumnId): number => order.indexOf(id) + 1;
  const optional = section === "OPTION";
  const rest = order.length - 3;

  const create = (service: string, how: CommitKey): void => {
    const text = service.trim();
    if (text === "") return;
    setPending(text);
    void onCreate(section, text).then((id) => {
      setPending(null);
      if (id !== null) onCreated(id, how);
    });
  };

  const paste = (event: ClipboardEvent<HTMLTableRowElement>): void => {
    const text = event.clipboardData.getData("text/plain");
    if (!looksLikeBlock(text)) return;
    event.preventDefault();
    const lines = parsePastedLines(text, currency, reference);
    if (lines.length === 0) return;
    setPending(`${lines.length} linhas…`);
    void onPaste(section, lines).then((id) => {
      setPending(null);
      if (id !== null) onCreated(id, "Enter");
    });
  };

  return (
    <GridRow
      rowIndex={rowIndex}
      rowKey="new"
      className="q-row q-row--new"
      data-type={optional ? "option" : "base"}
      onPaste={paste}
      onDragOver={onDragOver}
    >
      <td className="q-cell-handle" aria-hidden="true">
        <span className="q-plus">+</span>
      </td>
      <GridCell
        col="type"
        colIndex={at("type")}
        kind="action"
        label={`Tipo da nova linha (${optional ? "opcional" : "incluído"}; O alterna)`}
        value=""
        onActivate={() => setSection(optional ? "BASE" : "OPTION")}
        onCellKeyDown={(event) => {
          if (event.key !== "o" && event.key !== "O") return false;
          event.preventDefault();
          setSection(optional ? "BASE" : "OPTION");
          return true;
        }}
      >
        <span className="q-type" data-type={optional ? "option" : "base"}>
          {optional ? "Opcional" : "Incluído"}
        </span>
      </GridCell>
      <GridCell
        col="service"
        colIndex={at("service")}
        label="Serviço da nova linha"
        value=""
        display={pending ?? undefined}
        disabled={pending !== null}
        trapTab
        maxLength={200}
        placeholder="Escreva um serviço para adicionar…"
        onCommit={create}
      />
      <td className="q-new-hint" colSpan={rest} aria-hidden="true">
        {pending === null ? (
          <>
            <span className="q-new-hint__category">
              Categoria deduzida do texto (por exemplo “voo” ou “hotel”).
            </span>{" "}
            {PASTE_HINT}
          </>
        ) : (
          "A criar…"
        )}
      </td>
    </GridRow>
  );
}
