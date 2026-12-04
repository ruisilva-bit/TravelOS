import { useCallback, useState } from "react";

/** Optional column groups the person can hide; the choice is remembered in the browser. */
export type ColumnGroup = "supplier" | "description" | "dates";

export type ColumnId =
  | "handle"
  | "type"
  | "service"
  | "category"
  | "quantity"
  | "net"
  | "recommended"
  | "pvp"
  | "margin"
  | "supplier"
  | "description"
  | "start"
  | "end"
  | "actions";

interface ColumnDefinition {
  readonly id: ColumnId;
  readonly label: string;
  /** Width in rem; the service column takes whatever space is left over. */
  readonly width: number;
  readonly group?: ColumnGroup;
  readonly numeric?: boolean;
}

export const COLUMN_DEFINITIONS: readonly ColumnDefinition[] = [
  { id: "handle", label: "", width: 3.5 },
  { id: "type", label: "Tipo", width: 5.75 },
  { id: "service", label: "Serviço", width: 10.5 },
  { id: "category", label: "Categoria", width: 7 },
  { id: "quantity", label: "Qtd", width: 2.75, numeric: true },
  { id: "net", label: "NET forn.", width: 5.5, numeric: true },
  { id: "recommended", label: "Recomend.", width: 5.5, numeric: true },
  { id: "pvp", label: "PVP", width: 5.5, numeric: true },
  { id: "margin", label: "% margem", width: 4.5, numeric: true },
  { id: "supplier", label: "Fornecedor", width: 6.75, group: "supplier" },
  { id: "description", label: "Descrição", width: 12, group: "description" },
  { id: "start", label: "Início", width: 5.25, group: "dates" },
  { id: "end", label: "Fim", width: 5.25, group: "dates" },
  { id: "actions", label: "", width: 4.5 },
];

export const GROUP_LABELS: Record<ColumnGroup, string> = {
  supplier: "Fornecedor",
  description: "Descrição",
  dates: "Datas",
};

export type GroupVisibility = Record<ColumnGroup, boolean>;

const DEFAULT_VISIBILITY: GroupVisibility = { supplier: true, description: false, dates: true };
const STORAGE_KEY = "travelos.quote-sheet.columns";

const readVisibility = (): GroupVisibility => {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === null) return DEFAULT_VISIBILITY;
    const parsed = JSON.parse(raw) as Partial<Record<ColumnGroup, unknown>>;
    return {
      supplier: typeof parsed.supplier === "boolean" ? parsed.supplier : true,
      description: typeof parsed.description === "boolean" ? parsed.description : false,
      dates: typeof parsed.dates === "boolean" ? parsed.dates : true,
    };
  } catch {
    return DEFAULT_VISIBILITY;
  }
};

/** Which optional columns are shown. Storage may be missing or blocked: the defaults then apply. */
export function useColumnVisibility(): {
  readonly visibility: GroupVisibility;
  readonly toggle: (group: ColumnGroup) => void;
} {
  const [visibility, setVisibility] = useState<GroupVisibility>(readVisibility);
  const toggle = useCallback((group: ColumnGroup): void => {
    setVisibility((current) => {
      const next = { ...current, [group]: !current[group] };
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Private mode or blocked storage: the choice just lasts for this visit.
      }
      return next;
    });
  }, []);
  return { visibility, toggle };
}

/** The columns on screen, in order. */
export const visibleColumns = (visibility: GroupVisibility): readonly ColumnDefinition[] =>
  COLUMN_DEFINITIONS.filter((column) => column.group === undefined || visibility[column.group]);

/** Narrowest width the table needs for these columns, so a narrow screen scrolls instead of squeezing. */
export const columnsMinWidthRem = (columns: readonly ColumnDefinition[]): number =>
  columns.reduce((total, column) => total + column.width, 0);
