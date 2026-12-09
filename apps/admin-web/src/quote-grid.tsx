import { Dialog } from "@travelos/design-system";
import { Fragment, useEffect, useRef, useState } from "react";
import type { DragEvent, KeyboardEvent } from "react";

import { catalogFields, catalogPrices, wouldOverwritePrices } from "./catalog/catalog-line.js";
import type { CatalogItem } from "./catalog/catalog-cells.js";
import { CatalogPickDialog } from "./catalog/catalog-pick-dialog.js";
import { Grid, focusGridCell } from "./grid/index.js";
import type { CommitKey } from "./grid/index.js";
import {
  GROUP_LABELS,
  columnsMinWidthRem,
  useColumnVisibility,
  visibleColumns,
} from "./quote-columns.js";
import type { ColumnGroup, ColumnId } from "./quote-columns.js";
import { QuoteDetailRow } from "./quote-detail-row.js";
import { inferQuoteLineCategory, warningText } from "./quote-format.js";
import type { QuoteDetail, QuoteLine, QuoteSection } from "./quote-format.js";
import { QuoteGridFooter } from "./quote-grid-footer.js";
import { QuoteGridRow } from "./quote-grid-row.js";
import { QuoteNewRow } from "./quote-new-row.js";
import { orderAfterKeyboardMove, orderAfterMove, sectionLines } from "./quote-order.js";
import type { MoveDirection, OrderEntry } from "./quote-order.js";
import type { PastedLine } from "./quote-paste.js";

const SECTION_NAME: Record<QuoteSection, string> = { BASE: "Incluído", OPTION: "Opcional" };

const ARROW_MOVES: Readonly<Record<string, MoveDirection>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "to-base",
  ArrowRight: "to-option",
};

export interface FocusRequest {
  readonly lineId: string;
  readonly col: string;
  readonly nonce: number;
}

export interface QuoteGridProps {
  readonly detail: QuoteDetail;
  readonly editable: boolean;
  /** Focus (and briefly highlight) a cell; `nonce` lets the same one be requested again. */
  readonly focusRequest: FocusRequest | null;
  readonly onPatchLine: (line: QuoteLine, patch: Partial<QuoteLine>) => void;
  /** A catalog item was applied to an existing line (its pictures may follow into the proposal). */
  readonly onCatalogPicked: (line: QuoteLine, item: CatalogItem) => void;
  readonly onAddLine: (
    section: QuoteSection,
    service: string,
    category: QuoteLine["category"],
  ) => Promise<string | null>;
  readonly onPasteLines: (
    section: QuoteSection,
    lines: readonly PastedLine[],
  ) => Promise<string | null>;
  readonly onCreateFromCatalog: (
    section: QuoteSection,
    item: CatalogItem,
  ) => Promise<string | null>;
  readonly onSaveToCatalog: (line: QuoteLine) => void;
  readonly onSearchHotel: (line: QuoteLine) => void;
  readonly onDuplicate: (line: QuoteLine) => Promise<string | null>;
  readonly onDelete: (line: QuoteLine) => Promise<void>;
  readonly onReorder: (order: OrderEntry[]) => void;
  readonly onFocusCell: (lineId: string, col: string) => void;
}

interface DropTarget {
  readonly section: QuoteSection;
  readonly index: number;
}

/**
 * The quote sheet: ONE grid for included and optional lines (Tipo column), an always-present empty
 * row at the bottom, details that open under their line, and drag-to-reorder across both kinds.
 */
export function QuoteGrid({
  detail,
  editable,
  focusRequest,
  onPatchLine,
  onCatalogPicked,
  onAddLine,
  onPasteLines,
  onCreateFromCatalog,
  onSaveToCatalog,
  onSearchHotel,
  onDuplicate,
  onDelete,
  onReorder,
  onFocusCell,
}: QuoteGridProps) {
  const { quote, lines, warnings } = detail;
  const { visibility, toggle } = useColumnVisibility();
  const columns = visibleColumns(visibility);
  const order: ColumnId[] = columns.map((column) => column.id);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [deleting, setDeleting] = useState<QuoteLine | null>(null);
  const [picking, setPicking] = useState<{ line: QuoteLine; item: CatalogItem } | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<DropTarget | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const handledFocus = useRef<number | null>(null);
  const refocus = useRef<{ lineId: string; col: string } | null>(null);
  const root = useRef<HTMLDivElement | null>(null);

  const rows = [...sectionLines(lines, "BASE"), ...sectionLines(lines, "OPTION")];

  useEffect(() => {
    const target = refocus.current;
    if (target === null || root.current === null) return;
    refocus.current = null;
    focusGridCell(root.current, target.lineId, target.col);
  });

  useEffect(() => {
    if (focusRequest === null || root.current === null) return;
    if (handledFocus.current === focusRequest.nonce) return;
    const row = root.current.querySelector<HTMLElement>(`[data-line-id="${focusRequest.lineId}"]`);
    // A line that was just created may reach the screen a moment after the request: retry on
    // the next change of the lines, once.
    if (row === null) return;
    handledFocus.current = focusRequest.nonce;
    row.scrollIntoView?.({ block: "nearest" });
    focusGridCell(root.current, focusRequest.lineId, focusRequest.col);
    setHighlight(focusRequest.lineId);
    window.setTimeout(() => setHighlight(null), 2200);
  }, [focusRequest, lines]);

  const warningsOf = (lineId: string): string[] =>
    warnings.filter((warning) => warning.lineId === lineId).map((w) => warningText(w.code));

  const move = (line: QuoteLine, direction: MoveDirection, col = "handle"): void => {
    const next = orderAfterKeyboardMove(lines, line.id, direction);
    if (next === null) return;
    refocus.current = { lineId: line.id, col };
    const placed = next.find((entry) => entry.lineId === line.id);
    const group = next.filter((entry) => entry.section === placed?.section);
    const place = group.findIndex((entry) => entry.lineId === line.id) + 1;
    setAnnouncement(
      `${line.service} movida para a posição ${place} de ${group.length} (${SECTION_NAME[placed?.section ?? "BASE"]}).`,
    );
    onReorder(next);
  };

  /** Fills an existing line from the catalog; asks first when it would replace typed prices. */
  const pickCatalog = (line: QuoteLine, item: CatalogItem): void => {
    if (wouldOverwritePrices(line, item, quote.currencyCode)) {
      setPicking({ line, item });
      return;
    }
    onPatchLine(line, { ...catalogFields(item), ...catalogPrices(item, quote.currencyCode) });
    onCatalogPicked(line, item);
  };

  const toggleType = (line: QuoteLine): void =>
    move(line, line.section === "BASE" ? "to-option" : "to-base", "type");

  const toggleDetails = (line: QuoteLine): void =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(line.id)) next.add(line.id);
      return next;
    });

  const onRowKeyDown = (line: QuoteLine) => (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (!editable) return;
    if (event.altKey && !event.ctrlKey && !event.metaKey) {
      const direction = ARROW_MOVES[event.key];
      if (direction !== undefined) {
        event.preventDefault();
        move(line, direction, (event.target as HTMLElement).getAttribute("data-c") ?? "handle");
      }
      return;
    }
    // Single-letter shortcuts only on the row handle, so typing in cells is never hijacked.
    const target = event.target as HTMLElement;
    if (!target.hasAttribute("data-handle") || event.ctrlKey || event.metaKey) return;
    if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      if (root.current !== null) focusGridCell(root.current, "new", "service");
    } else if (event.key === "d" || event.key === "D") {
      event.preventDefault();
      void onDuplicate(line).then((id) => id !== null && onFocusCell(id, "service"));
    } else if (event.key === "Delete") {
      event.preventDefault();
      setDeleting(line);
    }
  };

  const dropAtEnd = (): DropTarget => {
    const last = rows[rows.length - 1];
    const section = last?.section ?? "BASE";
    return { section, index: sectionLines(lines, section).filter((l) => l.id !== dragId).length };
  };

  const onRowDragOver = (line: QuoteLine) => (event: DragEvent<HTMLTableRowElement>) => {
    if (dragId === null) return;
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > box.top + box.height / 2;
    const siblings = sectionLines(lines, line.section).filter((entry) => entry.id !== dragId);
    const at = siblings.findIndex((entry) => entry.id === line.id);
    setDrop({ section: line.section, index: at === -1 ? siblings.length : at + (after ? 1 : 0) });
  };

  const finishDrag = (): void => {
    setDragId(null);
    setDrop(null);
  };

  const onDrop = (event: DragEvent<HTMLElement>): void => {
    event.preventDefault();
    const line = lines.find((entry) => entry.id === dragId);
    if (line !== undefined) {
      const target = drop ?? dropAtEnd();
      onReorder(orderAfterMove(lines, line.id, target.section, target.index));
      setAnnouncement(`${line.service} movida para ${SECTION_NAME[target.section]}.`);
    }
    finishDrag();
  };

  const edgeOf = (line: QuoteLine): "before" | "after" | null => {
    if (drop === null || dragId === null || drop.section !== line.section) return null;
    const siblings = sectionLines(lines, line.section).filter((entry) => entry.id !== dragId);
    if (drop.index < siblings.length) return siblings[drop.index]?.id === line.id ? "before" : null;
    return siblings[siblings.length - 1]?.id === line.id ? "after" : null;
  };

  const created = (lineId: string, how: CommitKey): void => {
    if (how === "Tab") onFocusCell(lineId, "net");
    else if (root.current !== null) focusGridCell(root.current, "new", "service");
  };

  return (
    <div ref={root} className="q-sheet">
      <div className="q-toolbar" role="group" aria-label="Colunas visíveis">
        <span>Colunas:</span>
        {(Object.keys(GROUP_LABELS) as ColumnGroup[]).map((group) => (
          <button
            key={group}
            type="button"
            className="q-toggle"
            aria-pressed={visibility[group]}
            onClick={() => toggle(group)}
          >
            {GROUP_LABELS[group]}
          </button>
        ))}
      </div>
      <div
        className="q-sheet__scroll"
        onDragOver={(event) => dragId !== null && event.preventDefault()}
        onDrop={onDrop}
      >
        <Grid
          label="Linhas do orçamento"
          rowCount={rows.length + 2}
          colCount={order.length}
          className="q-table"
          style={{ minWidth: `${columnsMinWidthRem(columns)}rem` }}
        >
          <thead>
            <tr role="row" aria-rowindex={1}>
              {columns.map((column, index) => (
                <th
                  key={column.id}
                  role="columnheader"
                  scope="col"
                  aria-colindex={index + 1}
                  data-c={column.id}
                  className={column.numeric ? "q-num" : undefined}
                  style={column.id === "service" ? undefined : { width: `${column.width}rem` }}
                >
                  {column.label === "" ? (
                    <span className="sr-only">{column.id === "handle" ? "Mover" : "Ações"}</span>
                  ) : (
                    column.label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((line, index) => (
              <Fragment key={line.id}>
                <QuoteGridRow
                  line={line}
                  rowIndex={index + 2}
                  quote={quote}
                  order={order}
                  editable={editable}
                  warnings={warningsOf(line.id)}
                  highlighted={highlight === line.id}
                  dragging={dragId === line.id}
                  dropEdge={edgeOf(line)}
                  expanded={expanded.has(line.id)}
                  onPatch={(patch) => onPatchLine(line, patch)}
                  onToggleType={() => toggleType(line)}
                  onToggleDetails={() => toggleDetails(line)}
                  onDuplicate={() =>
                    void onDuplicate(line).then((id) => id !== null && onFocusCell(id, "service"))
                  }
                  onDelete={() => setDeleting(line)}
                  onPickCatalog={(item) => pickCatalog(line, item)}
                  onSaveToCatalog={() => onSaveToCatalog(line)}
                  onSearchHotel={() => onSearchHotel(line)}
                  onDragStart={(event) => {
                    event.dataTransfer.setData("text/plain", line.id);
                    event.dataTransfer.effectAllowed = "move";
                    const row = event.currentTarget.closest("tr");
                    if (row !== null) event.dataTransfer.setDragImage?.(row, 16, 16);
                    setDragId(line.id);
                  }}
                  onDragEnd={finishDrag}
                  onDragOver={onRowDragOver(line)}
                  onKeyDown={onRowKeyDown(line)}
                />
                {expanded.has(line.id) ? (
                  <QuoteDetailRow
                    line={line}
                    columns={order.length}
                    editable={editable}
                    onPatch={(patch) => onPatchLine(line, patch)}
                  />
                ) : null}
              </Fragment>
            ))}
            {editable ? (
              <QuoteNewRow
                rowIndex={rows.length + 2}
                order={order}
                currency={quote.currencyCode}
                reference={quote.startDate}
                onCreate={(section, service) =>
                  onAddLine(section, service, inferQuoteLineCategory(service))
                }
                onPaste={onPasteLines}
                onCreateFromCatalog={onCreateFromCatalog}
                onCreated={created}
                onDragOver={(event) => {
                  if (dragId === null) return;
                  event.preventDefault();
                  setDrop(dropAtEnd());
                }}
              />
            ) : null}
          </tbody>
          <QuoteGridFooter lines={lines} quote={quote} columns={order.length} />
        </Grid>
      </div>
      {editable ? (
        <p className="q-help" id="quote-sheet-help">
          Setas movem entre células; escreva para editar, Enter ou Tab gravam e avançam, Esc
          cancela. Tipo: clique ou tecla O. Na pega da linha: Espaço abre os detalhes, N linha nova,
          D duplicar, Delete apagar, Alt+↑/↓ mover.
        </p>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
      <CatalogPickDialog
        picking={picking}
        onClose={() => setPicking(null)}
        onChoose={(withPrices) => {
          const current = picking;
          setPicking(null);
          if (current === null) return;
          onPatchLine(current.line, {
            ...catalogFields(current.item),
            ...(withPrices ? catalogPrices(current.item, quote.currencyCode) : {}),
          });
          onCatalogPicked(current.line, current.item);
        }}
      />
      <Dialog
        open={deleting !== null}
        tone="danger"
        title="Apagar linha?"
        description={
          deleting === null
            ? undefined
            : `A linha “${deleting.service}” será removida do orçamento.`
        }
        confirmLabel="Apagar linha"
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          const line = deleting;
          setDeleting(null);
          if (line !== null) void onDelete(line);
        }}
      />
    </div>
  );
}
