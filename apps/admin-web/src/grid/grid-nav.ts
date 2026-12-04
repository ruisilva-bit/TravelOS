/**
 * DOM navigation for the grid. The markup is the single source of truth: rows carry `data-grid-row`
 * (and an optional stable `data-row-key`), cells carry `data-grid-cell` and a column id `data-c`.
 * Keeping navigation on the DOM means rows can come and go (new lines, reorders, expanded details)
 * without any registry that could drift out of date.
 */

const ROW = "tr[data-grid-row]";
const CELL = "[data-grid-cell]";

export interface GridMove {
  /** Rows to move (negative is up). */
  readonly dr: number;
  /** Cells to move (negative is left). */
  readonly dc: number;
  /** Tab semantics: wraps to the next or previous row and skips cells marked `data-skip-tab`. */
  readonly tab?: boolean;
}

const rowsOf = (root: HTMLElement): HTMLElement[] =>
  Array.from(root.querySelectorAll<HTMLElement>(ROW)).filter((row) => row.querySelector(CELL));

const cellsOf = (row: HTMLElement): HTMLElement[] =>
  Array.from(row.querySelectorAll<HTMLElement>(CELL));

const rootOf = (cell: HTMLElement): HTMLElement | null =>
  cell.closest<HTMLElement>("[data-grid-root]");

/** The cell a move from `cell` lands on, or null when it would leave the grid. */
export const neighbour = (cell: HTMLElement, move: GridMove): HTMLElement | null => {
  const root = rootOf(cell);
  const row = cell.closest<HTMLElement>(ROW);
  if (root === null || row === null) return null;
  const rows = rowsOf(root);
  const rowIndex = rows.indexOf(row);
  const cells = cellsOf(row);
  const cellIndex = cells.indexOf(cell);
  if (move.dr !== 0) {
    const target = rows[rowIndex + move.dr];
    if (target === undefined) return null;
    const targets = cellsOf(target);
    const column = cell.getAttribute("data-c");
    return (
      targets.find((candidate) => candidate.getAttribute("data-c") === column) ??
      targets[Math.min(cellIndex, targets.length - 1)] ??
      null
    );
  }
  const step = Math.sign(move.dc);
  if (step === 0) return cell;
  if (move.tab !== true) return cells[cellIndex + step] ?? null;
  let r = rowIndex;
  let c = cellIndex + step;
  for (;;) {
    let line = cellsOf(rows[r] ?? row);
    while (c >= 0 && c < line.length) {
      const candidate = line[c];
      if (candidate !== undefined && !candidate.hasAttribute("data-skip-tab")) return candidate;
      c += step;
    }
    r += step;
    const next = rows[r];
    if (next === undefined) return null;
    line = cellsOf(next);
    c = step > 0 ? 0 : line.length - 1;
  }
};

/** First or last cell of the row, or of the whole grid. */
export const edge = (
  cell: HTMLElement,
  where: "row-start" | "row-end" | "grid-start" | "grid-end",
) => {
  const root = rootOf(cell);
  const row = cell.closest<HTMLElement>(ROW);
  if (root === null || row === null) return null;
  const rows = rowsOf(root);
  const targetRow =
    where === "grid-start" ? rows[0] : where === "grid-end" ? rows[rows.length - 1] : row;
  const cells = targetRow === undefined ? [] : cellsOf(targetRow);
  return (where.endsWith("start") ? cells[0] : cells[cells.length - 1]) ?? null;
};

/** Makes `cell` the grid's only tab stop (roving tabindex). */
export const setTabStop = (root: HTMLElement, cell: HTMLElement): void => {
  for (const stop of root.querySelectorAll<HTMLElement>(`${CELL}[tabindex="0"]`)) {
    if (stop !== cell) stop.tabIndex = -1;
  }
  cell.tabIndex = 0;
};

/** Guarantees the grid can be entered with Tab even after rows were added or removed. */
export const ensureTabStop = (root: HTMLElement): void => {
  if (root.querySelector(`${CELL}[tabindex="0"]`) !== null) return;
  const first = Array.from(root.querySelectorAll<HTMLElement>(CELL)).find(
    (cell) => !cell.hasAttribute("data-skip-tab"),
  );
  if (first !== undefined) first.tabIndex = 0;
};

/** Focuses a cell by row key and column id; false when it is not on screen. */
export const focusGridCell = (root: ParentNode, rowKey: string, column: string): boolean => {
  const rows = Array.from(root.querySelectorAll<HTMLElement>(ROW));
  const row = rows.find((candidate) => candidate.getAttribute("data-row-key") === rowKey);
  const cell = Array.from(row?.querySelectorAll<HTMLElement>(CELL) ?? []).find(
    (candidate) => candidate.getAttribute("data-c") === column,
  );
  if (cell === undefined) return false;
  cell.focus();
  return true;
};
