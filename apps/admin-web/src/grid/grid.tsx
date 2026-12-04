import { useEffect, useRef } from "react";
import type { CSSProperties, FocusEvent, HTMLAttributes, ReactNode } from "react";

import { ensureTabStop, setTabStop } from "./grid-nav.js";

export interface GridProps {
  /** Accessible name of the grid. */
  readonly label: string;
  readonly rowCount: number;
  readonly colCount: number;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly children: ReactNode;
}

/**
 * A spreadsheet-style table: role="grid", one tab stop (roving tabindex) and keyboard navigation
 * done by the cells (see GridCell). Content is plain `<thead>/<tbody>/<tfoot>` markup that uses
 * GridRow and GridCell.
 */
export function Grid({ label, rowCount, colCount, className, style, children }: GridProps) {
  const table = useRef<HTMLTableElement | null>(null);

  // Rows come and go; make sure Tab can always enter the grid.
  useEffect(() => {
    if (table.current !== null) ensureTabStop(table.current);
  });

  const onFocus = (event: FocusEvent<HTMLTableElement>): void => {
    const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-grid-cell]");
    if (cell !== null && table.current !== null) setTabStop(table.current, cell);
  };

  return (
    <table
      ref={table}
      role="grid"
      data-grid-root
      aria-label={label}
      aria-rowcount={rowCount}
      aria-colcount={colCount}
      className={className}
      style={style}
      onFocus={onFocus}
    >
      {children}
    </table>
  );
}

export interface GridRowProps extends HTMLAttributes<HTMLTableRowElement> {
  /** 1-based position among all rows, header included, for `aria-rowindex`. */
  readonly rowIndex: number;
  /** Stable id of the row (survives reorders); used to restore focus. */
  readonly rowKey: string;
}

export function GridRow({ rowIndex, rowKey, children, ...rest }: GridRowProps) {
  return (
    <tr role="row" data-grid-row data-row-key={rowKey} aria-rowindex={rowIndex} {...rest}>
      {children}
    </tr>
  );
}
