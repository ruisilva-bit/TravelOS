import {
  CategoryChip,
  MenuButton,
  currencyFractionDigits,
  formatMoney,
} from "@travelos/design-system";
import type { DragEvent, KeyboardEvent, ReactNode } from "react";

import { CatalogServiceCell, SupplierCell } from "./catalog/catalog-cells.js";
import type { CatalogItem } from "./catalog/catalog-cells.js";
import { GridCell, GridRow, isoToShort } from "./grid/index.js";
import type { GridCellProps } from "./grid/index.js";
import {
  CATEGORY_CHIP_LABELS,
  CATEGORY_ORDER,
  agencyNetMinor,
  categoryTone,
  decimalToMinor,
  formatBp,
  lineMarginBp,
  minorToDecimal,
  nightsBetween,
  suggestPvpMinor,
} from "./quote-format.js";
import type { QuoteCategory, QuoteDetail, QuoteLine } from "./quote-format.js";
import type { ColumnId } from "./quote-columns.js";

const CATEGORY_OPTIONS = CATEGORY_ORDER.map((value) => ({
  value,
  label: CATEGORY_CHIP_LABELS[value],
}));

export interface QuoteGridRowProps {
  readonly line: QuoteLine;
  readonly rowIndex: number;
  readonly quote: QuoteDetail["quote"];
  /** Visible columns, in order. */
  readonly order: readonly ColumnId[];
  readonly editable: boolean;
  readonly warnings: readonly string[];
  readonly highlighted: boolean;
  readonly dragging: boolean;
  readonly dropEdge: "before" | "after" | null;
  readonly expanded: boolean;
  readonly onPatch: (patch: Partial<QuoteLine>) => void;
  readonly onToggleType: () => void;
  readonly onToggleDetails: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
  readonly onPickCatalog: (item: CatalogItem) => void;
  readonly onSaveToCatalog: () => void;
  readonly onSearchHotel: () => void;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDragOver: (event: DragEvent<HTMLTableRowElement>) => void;
  readonly onKeyDown: (event: KeyboardEvent<HTMLTableRowElement>) => void;
}

type MoneyField = "netSupplierMinor" | "recommendedMinor" | "pvpMinor";

/** One service line: a row of grid cells. Every cell saves on its own through `onPatch`. */
export function QuoteGridRow({
  line,
  rowIndex,
  quote,
  order,
  editable,
  warnings,
  highlighted,
  dragging,
  dropEdge,
  expanded,
  onPatch,
  onToggleType,
  onToggleDetails,
  onDuplicate,
  onDelete,
  onPickCatalog,
  onSaveToCatalog,
  onSearchHotel,
  onDragStart,
  onDragEnd,
  onDragOver,
  onKeyDown,
}: QuoteGridRowProps) {
  const currency = quote.currencyCode;
  const digits = currencyFractionDigits(currency);
  const name = line.service === "" ? "sem nome" : line.service;
  const at = (id: ColumnId): number => order.indexOf(id) + 1;
  const optional = line.section === "OPTION";
  const agencyNet = agencyNetMinor(
    line.netSupplierMinor,
    line.recommendedMinor,
    quote.agencyNetShareBp,
  );
  const margin = lineMarginBp(line.pvpMinor, agencyNet);
  const nights =
    line.category === "ACCOMMODATION" ? nightsBetween(line.startDate, line.endDate) : null;

  const decimalOf = (minor: string): string =>
    minor === "0" ? "" : minorToDecimal(minor, currency);
  const shownMoney = (minor: string) =>
    minor === "0" ? "" : formatMoney(minorToDecimal(minor, currency), currency);
  const money = (
    id: ColumnId,
    field: MoneyField,
    label: string,
    extra: Partial<Pick<GridCellProps, "suggestion" | "display">> = {},
  ) => (
    <GridCell
      key={id}
      col={id}
      colIndex={at(id)}
      kind="money"
      align="end"
      label={`${label}: ${name}`}
      value={decimalOf(line[field])}
      display={shownMoney(line[field])}
      fractionDigits={digits}
      disabled={!editable}
      onCommit={(value) => {
        const minor = decimalToMinor(value === "" ? "0" : value, currency);
        if (minor !== line[field]) onPatch({ [field]: minor });
      }}
      {...extra}
    />
  );

  // Offered only while the PVP was never typed (0) and there is a NET to work from.
  const suggestion =
    editable && line.pvpMinor === "0" && agencyNet !== "0"
      ? minorToDecimal(
          suggestPvpMinor(agencyNet, quote.targetMarginBp, quote.roundingUnit, digits),
          currency,
        )
      : undefined;

  const text = (id: ColumnId, field: "supplier" | "description", label: string, max: number) => {
    const commit = (value: string): void =>
      onPatch({ [field]: value.trim() === "" ? null : value.trim() });
    const props = {
      col: id,
      colIndex: at(id),
      label: `${label}: ${name}`,
      value: line[field] ?? "",
      disabled: !editable,
      maxLength: max,
      onCommit: commit,
    };
    return field === "supplier" ? (
      <SupplierCell key={id} {...props} onPick={commit} />
    ) : (
      <GridCell key={id} {...props} />
    );
  };

  const date = (id: ColumnId, field: "startDate" | "endDate", label: string) => {
    const iso = line[field];
    return (
      <GridCell
        key={id}
        col={id}
        colIndex={at(id)}
        kind="date"
        label={`${label}: ${name}`}
        value={iso ?? ""}
        reference={quote.startDate}
        disabled={!editable}
        display={iso === null ? "" : isoToShort(iso)}
        data={{ title: field === "endDate" && nights !== null ? `${nights} noites` : undefined }}
        onCommit={(value) => onPatch({ [field]: value === "" ? null : value })}
      />
    );
  };

  const cells: Record<ColumnId, ReactNode> = {
    handle: (
      <GridCell
        key="handle"
        col="handle"
        colIndex={at("handle")}
        kind="action"
        label={`Mover linha ${name}`}
        value=""
        className="q-cell-handle"
        data={{
          "data-handle": "",
          "aria-keyshortcuts": "Alt+ArrowUp Alt+ArrowDown Space N D Delete",
        }}
        onActivate={onToggleDetails}
      >
        <span
          className="q-grip"
          draggable={editable}
          aria-hidden="true"
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onClick={(event) => event.stopPropagation()}
        >
          ⋮⋮
        </span>
        <span className="q-chevron" aria-hidden="true">
          {expanded ? "▾" : "▸"}
        </span>
        <span className="sr-only" aria-live="polite">
          {expanded ? "Detalhes abertos" : ""}
        </span>
      </GridCell>
    ),
    type: (
      <GridCell
        key="type"
        col="type"
        colIndex={at("type")}
        kind="action"
        label={`Tipo: ${name} (${optional ? "opcional" : "incluído"}; O alterna)`}
        value=""
        disabled={!editable}
        onActivate={onToggleType}
        onCellKeyDown={(event) => {
          if (event.key !== "o" && event.key !== "O") return false;
          event.preventDefault();
          onToggleType();
          return true;
        }}
      >
        <span className="q-type" data-type={optional ? "option" : "base"}>
          {optional ? "Opcional" : "Incluído"}
        </span>
      </GridCell>
    ),
    service: (
      <CatalogServiceCell
        key="service"
        col="service"
        colIndex={at("service")}
        label={`Serviço: ${name}`}
        value={line.service}
        maxLength={200}
        disabled={!editable}
        onCommit={(value) => {
          if (value.trim() !== "") onPatch({ service: value.trim() });
        }}
        onPick={onPickCatalog}
      />
    ),
    category: (
      <GridCell
        key="category"
        col="category"
        colIndex={at("category")}
        kind="select"
        label={`Categoria: ${name}`}
        value={line.category}
        options={CATEGORY_OPTIONS}
        disabled={!editable}
        skipTab
        display={
          <CategoryChip tone={categoryTone(line.category)}>
            {CATEGORY_CHIP_LABELS[line.category]}
          </CategoryChip>
        }
        onCommit={(value) => onPatch({ category: value as QuoteCategory })}
      />
    ),
    quantity: (
      <GridCell
        key="quantity"
        col="quantity"
        colIndex={at("quantity")}
        kind="integer"
        align="end"
        min={1}
        max={1000}
        invalidMessage="Indique uma quantidade entre 1 e 1000."
        label={`Quantidade: ${name}`}
        value={String(line.quantity)}
        disabled={!editable}
        onCommit={(value) => {
          const quantity = Number.parseInt(value, 10);
          if (quantity >= 1 && quantity <= 1000) onPatch({ quantity });
        }}
      />
    ),
    net: money("net", "netSupplierMinor", "NET fornecedor"),
    recommended: money("recommended", "recommendedMinor", "Recomendado"),
    pvp: money("pvp", "pvpMinor", "PVP", {
      suggestion,
      display:
        suggestion === undefined ? (
          shownMoney(line.pvpMinor)
        ) : (
          <span className="g-ghost" title="Sugestão com a margem alvo. Tab ou Enter aceita.">
            {formatMoney(suggestion, currency)}
          </span>
        ),
    }),
    margin: (
      <GridCell
        key="margin"
        col="margin"
        colIndex={at("margin")}
        kind="readonly"
        align="end"
        skipTab
        label={`Margem: ${name}`}
        value=""
        display={margin === null ? "" : formatBp(margin)}
        data={{ title: "Margem desta linha: (PVP − NET agência) ÷ PVP" }}
      />
    ),
    supplier: text("supplier", "supplier", "Fornecedor", 200),
    description: text("description", "description", "Descrição", 2000),
    start: date("start", "startDate", "Início"),
    end: date("end", "endDate", "Fim"),
    actions: (
      <GridCell
        key="actions"
        col="actions"
        colIndex={at("actions")}
        kind="action"
        label={`Ações da linha ${name}`}
        value=""
        skipTab
        className="q-cell-actions"
        onActivate={() => undefined}
        onCellKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return false;
          event.preventDefault();
          event.currentTarget.querySelector<HTMLButtonElement>("button.ds-menu-trigger")?.click();
          return true;
        }}
      >
        {warnings.length > 0 ? (
          <span className="q-warn" title={warnings.join(" ")}>
            <span aria-hidden="true">!</span>
            <span className="sr-only">Aviso: {warnings.join(" ")}</span>
          </span>
        ) : null}
        <MenuButton
          label={`Menu da linha ${name}`}
          items={[
            { key: "duplicate", label: "Duplicar", onSelect: onDuplicate, disabled: !editable },
            {
              key: "details",
              label: expanded ? "Fechar detalhes" : "Detalhes",
              onSelect: onToggleDetails,
            },
            { key: "catalog", label: "Guardar no catálogo", onSelect: onSaveToCatalog },
            ...(line.category === "ACCOMMODATION"
              ? [
                  {
                    key: "hotel",
                    label: "Procurar hotel",
                    onSelect: onSearchHotel,
                    disabled: !editable,
                  },
                ]
              : []),
            {
              key: "delete",
              label: "Apagar",
              onSelect: onDelete,
              tone: "danger",
              disabled: !editable,
            },
          ]}
        />
      </GridCell>
    ),
  };

  return (
    <GridRow
      rowIndex={rowIndex}
      rowKey={line.id}
      className="q-row"
      data-line-id={line.id}
      data-category={categoryTone(line.category)}
      data-type={optional ? "option" : "base"}
      data-highlight={highlighted ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      data-drop={dropEdge ?? undefined}
      onDragOver={onDragOver}
      onKeyDown={onKeyDown}
    >
      {order.map((id) => cells[id])}
    </GridRow>
  );
}
