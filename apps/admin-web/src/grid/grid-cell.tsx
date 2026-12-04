import { useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { edge, neighbour } from "./grid-nav.js";
import type { GridMove } from "./grid-nav.js";
import {
  decimalToEditable,
  isoToEditable,
  parseDateInput,
  parseDecimalInput,
  parseIntegerInput,
} from "./parsers.js";

export type GridCellKind = "text" | "money" | "integer" | "date" | "select" | "action" | "readonly";

/** What triggered a commit: the quote sheet uses it to place focus after a line is created. */
export type CommitKey = "Enter" | "Tab" | "Arrow" | "blur";

export interface GridCellProps {
  /** Stable column id (`data-c`), used to move focus between rows. */
  readonly col: string;
  /** 1-based column position for `aria-colindex`. */
  readonly colIndex: number;
  readonly kind?: GridCellKind;
  /** Accessible name; a spreadsheet cell has no visible label of its own. */
  readonly label: string;
  /**
   * What is stored: the text for `text`, a canonical decimal ("1234.50") for `money`, digits for
   * `integer`, ISO for `date`, the option value for `select`. "" for an empty cell.
   */
  readonly value: string;
  /** What is shown while not editing; defaults to `value`. */
  readonly display?: ReactNode;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly maxLength?: number;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  /** `money`: decimals of the currency. */
  readonly fractionDigits?: number;
  /** `money`: a canonical decimal offered when the cell is left empty (accepted with Tab or Enter). */
  readonly suggestion?: string | undefined;
  /** `integer`: smallest and largest accepted value (anything else is marked invalid). */
  readonly min?: number;
  readonly max?: number;
  /** Shown on the input while its text cannot be read. */
  readonly invalidMessage?: string;
  /** `date`: ISO date used to complete a missing year. */
  readonly reference?: string | null;
  /** Tab walks past this cell (arrows and clicks still reach it). */
  readonly skipTab?: boolean;
  /** Tab always stays inside the cell after committing (the caller decides where focus goes). */
  readonly trapTab?: boolean;
  readonly className?: string;
  readonly align?: "end";
  /** `data-category` colour family, for chip-like cells. */
  readonly tone?: string;
  readonly data?: Readonly<Record<string, string | undefined>>;
  /** Called with the canonical value; `""` clears the cell. Not called when nothing changed. */
  readonly onCommit?: (value: string, how: CommitKey) => void;
  /** `action` cells: Enter, Space or a click. */
  readonly onActivate?: () => void;
  /** First look at keys on the focused cell; return true when the key was handled. */
  readonly onCellKeyDown?: (event: KeyboardEvent<HTMLElement>) => boolean | void;
  readonly children?: ReactNode;
}

const TEXT_KINDS: readonly GridCellKind[] = ["text", "money", "integer", "date"];

const START_CHAR: Partial<Record<GridCellKind, RegExp>> = {
  money: /^[\d.,]$/u,
  integer: /^\d$/u,
  date: /^\d$/u,
  text: /^[^\s]$|^ $/u,
};

type Parsed = { readonly ok: true; readonly value: string } | { readonly ok: false };

const toEditable = (kind: GridCellKind, value: string): string => {
  if (kind === "money") return value === "" ? "" : decimalToEditable(value);
  if (kind === "date") return value === "" ? "" : isoToEditable(value);
  return value;
};

/**
 * One cell of the grid. Not editing: a focusable gridcell. Typing starts an edit that replaces the
 * content, Enter or F2 or a click edits the existing text, Enter and Tab commit and advance, Esc
 * cancels. Parsing is pt-PT: decimal comma for money, "12/6" for dates.
 */
export function GridCell({
  col,
  colIndex,
  kind = "text",
  label,
  value,
  display,
  disabled = false,
  placeholder,
  maxLength,
  options,
  fractionDigits = 2,
  suggestion,
  reference = null,
  min,
  max,
  invalidMessage = "Valor inválido",
  skipTab,
  trapTab,
  className,
  align,
  tone,
  data,
  onCommit,
  onActivate,
  onCellKeyDown,
  children,
}: GridCellProps) {
  const cell = useRef<HTMLTableCellElement | null>(null);
  const field = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const closing = useRef(false);
  const select = useRef(true);
  const browsing = useRef(false);
  const editable = !disabled && (TEXT_KINDS.includes(kind) || kind === "select");
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing) return;
    const element = field.current;
    if (element === null) return;
    element.focus();
    if (element instanceof HTMLInputElement) {
      if (select.current) element.select();
      else element.setSelectionRange(element.value.length, element.value.length);
    }
  }, [editing]);

  const parse = (text: string, how: CommitKey): Parsed => {
    if (kind === "money") {
      // The suggestion is only ever accepted by Enter or Tab, never by leaving the cell.
      if (text.trim() === "" && suggestion !== undefined && (how === "Enter" || how === "Tab"))
        return { ok: true, value: suggestion };
      const parsed = parseDecimalInput(text, fractionDigits);
      return parsed === null ? { ok: false } : { ok: true, value: parsed };
    }
    if (kind === "date") {
      const parsed = parseDateInput(text, reference);
      return parsed === null ? { ok: false } : { ok: true, value: parsed };
    }
    if (kind === "integer") {
      const parsed = parseIntegerInput(text);
      if (parsed === null) return { ok: false };
      if (
        parsed === ""
          ? min !== undefined
          : (min !== undefined && parsed < min) || (max !== undefined && parsed > max)
      )
        return { ok: false };
      return { ok: true, value: String(parsed) };
    }
    return { ok: true, value: text };
  };

  const begin = (initial: string | null): void => {
    if (!editable) return;
    closing.current = false;
    select.current = initial === null;
    setInvalid(false);
    setDraft(initial ?? toEditable(kind, value));
  };

  /** Leaves edit mode; true when the edit ended (committed or cancelled), false when text was invalid. */
  const finish = (commit: boolean, how: CommitKey): boolean => {
    if (draft === null) return true;
    if (commit) {
      const parsed = parse(draft, how);
      if (!parsed.ok) {
        // Never a silent revert: the cell stays open and marked until fixed or cancelled with Esc.
        setInvalid(true);
        return false;
      }
      closing.current = true;
      setDraft(null);
      setInvalid(false);
      if (parsed.value !== value) onCommit?.(parsed.value, how);
      return true;
    }
    closing.current = true;
    setDraft(null);
    setInvalid(false);
    return true;
  };

  const go = (move: GridMove): void => {
    const here = cell.current;
    if (here === null) return;
    (neighbour(here, move) ?? here).focus();
  };

  const onEditKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false, "Enter");
      cell.current?.focus();
      return;
    }
    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    if (event.key !== "Enter" && event.key !== "Tab" && !(vertical && kind !== "select")) return;
    const back = event.shiftKey || event.key === "ArrowUp";
    const move: GridMove =
      event.key === "Tab" ? { dr: 0, dc: back ? -1 : 1, tab: true } : { dr: back ? -1 : 1, dc: 0 };
    const target = cell.current === null ? null : neighbour(cell.current, move);
    if (event.key === "Tab" && target === null && trapTab !== true) {
      // Leaving the grid: commit through the blur that the browser's own Tab causes.
      return;
    }
    event.preventDefault();
    const how: CommitKey = event.key === "Tab" ? "Tab" : event.key === "Enter" ? "Enter" : "Arrow";
    if (!finish(true, how)) return;
    (target ?? cell.current)?.focus();
  };

  const acceptSuggestion = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (kind !== "money" || suggestion === undefined || value !== "") return false;
    if (event.key !== "Enter" && event.key !== "Tab") return false;
    const move: GridMove =
      event.key === "Tab"
        ? { dr: 0, dc: event.shiftKey ? -1 : 1, tab: true }
        : { dr: event.shiftKey ? -1 : 1, dc: 0 };
    if (event.shiftKey && event.key === "Tab") return false;
    event.preventDefault();
    onCommit?.(suggestion, event.key === "Tab" ? "Tab" : "Enter");
    const target = cell.current === null ? null : neighbour(cell.current, move);
    (target ?? cell.current)?.focus();
    return true;
  };

  const onNavKey = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.target !== event.currentTarget) return;
    if (onCellKeyDown?.(event) === true) return;
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const key = event.key;
    const arrows: Record<string, GridMove> = {
      ArrowUp: { dr: -1, dc: 0 },
      ArrowDown: { dr: 1, dc: 0 },
      ArrowLeft: { dr: 0, dc: -1 },
      ArrowRight: { dr: 0, dc: 1 },
    };
    const arrow = arrows[key];
    if (arrow !== undefined && plain) {
      event.preventDefault();
      go(arrow);
    } else if ((key === "Home" || key === "End") && cell.current !== null) {
      event.preventDefault();
      const where = event.ctrlKey
        ? key === "Home"
          ? "grid-start"
          : "grid-end"
        : key === "Home"
          ? "row-start"
          : "row-end";
      edge(cell.current, where)?.focus();
    } else if (key === "Tab" && plain) {
      if (acceptSuggestion(event)) return;
      const target =
        cell.current === null
          ? null
          : neighbour(cell.current, {
              dr: 0,
              dc: event.shiftKey ? -1 : 1,
              tab: true,
            });
      if (target === null && trapTab !== true) return;
      event.preventDefault();
      (target ?? cell.current)?.focus();
    } else if (kind === "action" && !disabled && (key === "Enter" || key === " ")) {
      event.preventDefault();
      onActivate?.();
    } else if (!editable) {
      return;
    } else if (key === "Enter" && plain) {
      event.preventDefault();
      if (!acceptSuggestion(event)) begin(null);
    } else if (key === "F2") {
      event.preventDefault();
      begin(null);
    } else if ((key === "Delete" || key === "Backspace") && plain && kind !== "select") {
      event.preventDefault();
      if (value !== "") onCommit?.("", "Enter");
    } else if (key === "Dead" && kind === "text") {
      // An accent typed as a dead key: open the editor and let the composition land in the input.
      begin("");
    } else if (plain && key.length === 1 && kind !== "select") {
      if (START_CHAR[kind]?.test(key) === true) {
        event.preventDefault();
        begin(key);
      }
    }
  };

  const onClick = (): void => {
    if (disabled) return;
    if (kind === "action") onActivate?.();
    else if (!editing) begin(null);
  };

  const shown = display ?? (value === "" ? "" : value);
  const empty = shown === "" || shown === null;
  const common = {
    "aria-label": label,
    "aria-invalid": invalid ? true : undefined,
    title: invalid ? invalidMessage : undefined,
    onKeyDown: onEditKey,
    onBlur: () => {
      if (closing.current) {
        closing.current = false;
        return;
      }
      finish(true, "blur");
    },
  };

  return (
    <td
      ref={cell}
      role="gridcell"
      data-grid-cell
      data-c={col}
      data-skip-tab={skipTab === true ? "" : undefined}
      data-category={tone}
      data-editing={editing ? "true" : undefined}
      data-align={align}
      aria-colindex={colIndex}
      aria-readonly={editable ? undefined : true}
      aria-disabled={disabled ? true : undefined}
      aria-label={editing ? undefined : label}
      tabIndex={-1}
      className={["g-cell", className].filter(Boolean).join(" ")}
      onKeyDown={onNavKey}
      onClick={onClick}
      {...data}
    >
      {editing && kind === "select" ? (
        <select
          {...common}
          ref={(element) => {
            field.current = element;
          }}
          className="g-cell__input"
          value={draft}
          onKeyDown={(event) => {
            // Arrow keys only browse the options; Enter, Tab or leaving the cell commits.
            browsing.current = event.key === "ArrowUp" || event.key === "ArrowDown";
            onEditKey(event);
          }}
          onChange={(event) => {
            setDraft(event.target.value);
            // A pick with the mouse is final; browsing with the keyboard is not.
            if (!browsing.current && event.target.value !== value) {
              onCommit?.(event.target.value, "Arrow");
            }
          }}
        >
          {(options ?? []).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      ) : editing ? (
        <input
          {...common}
          ref={(element) => {
            field.current = element;
          }}
          className="g-cell__input"
          type="text"
          autoComplete="off"
          inputMode={kind === "money" ? "decimal" : kind === "integer" ? "numeric" : undefined}
          maxLength={maxLength}
          placeholder={suggestion === undefined ? placeholder : decimalToEditable(suggestion)}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
      ) : (
        <>
          {children}
          {children !== undefined ? null : (
            <span className="g-cell__text" data-empty={empty ? "true" : undefined}>
              {empty ? (placeholder ?? "") : shown}
            </span>
          )}
        </>
      )}
      {editing && invalid ? (
        <span className="g-cell__error" role="alert">
          {invalidMessage}
        </span>
      ) : null}
    </td>
  );
}
