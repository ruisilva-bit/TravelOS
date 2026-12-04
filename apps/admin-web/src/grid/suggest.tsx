import { useEffect, useId, useLayoutEffect, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { createPortal } from "react-dom";

/** One entry of an autocomplete list. */
export interface GridSuggestion {
  readonly id: string;
  /** Accessible name of the option and its main text. */
  readonly label: string;
  readonly detail?: string | undefined;
  readonly chip?: ReactNode;
  readonly trailing?: string | undefined;
}

/** Autocomplete for a text cell: the parent owns the search, the cell owns the keyboard. */
export interface GridSuggest {
  readonly items: readonly GridSuggestion[];
  /** Called with the text on every change while editing. */
  readonly onInput: (text: string) => void;
  /** Called when an entry is picked (Enter on the highlighted entry, or a click). */
  readonly onPick: (id: string) => void;
  /** Called when the edit ends (the parent drops its suggestions). */
  readonly onClose?: () => void;
}

/** ARIA combobox behaviour: Up/Down highlight, Enter picks, Esc closes the list (not the edit). */
export function useSuggest(
  suggest: GridSuggest | undefined,
  editing: boolean,
  onPicked: () => void,
) {
  const listId = useId();
  const [index, setIndex] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const items = suggest?.items;
  const open = suggest !== undefined && editing && !dismissed && (items?.length ?? 0) > 0;

  useEffect(() => {
    setIndex(-1);
    setDismissed(false);
  }, [items]);
  useEffect(() => {
    if (!editing) {
      setIndex(-1);
      setDismissed(false);
      suggest?.onClose?.();
    }
  }, [editing]);

  const pick = (id: string): void => {
    onPicked();
    suggest?.onPick(id);
  };

  /** true when the key was handled. */
  const onKey = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (suggest === undefined) return false;
    const count = items?.length ?? 0;
    if (!open) {
      if (event.key === "ArrowDown" && count > 0 && dismissed) {
        event.preventDefault();
        setDismissed(false);
        return true;
      }
      return false;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setIndex((current) =>
        event.key === "ArrowDown" ? (current + 1) % count : current <= 0 ? count - 1 : current - 1,
      );
      return true;
    }
    if (event.key === "Enter" && index >= 0) {
      const chosen = items?.[index];
      if (chosen === undefined) return false;
      event.preventDefault();
      pick(chosen.id);
      return true;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      return true;
    }
    return false;
  };

  const active = open && index >= 0 ? `${listId}-${index}` : undefined;
  return {
    open,
    listId,
    index,
    active,
    items: items ?? [],
    pick,
    onKey,
    inputProps: {
      role: "combobox" as const,
      "aria-autocomplete": "list" as const,
      "aria-expanded": open,
      "aria-controls": open ? listId : undefined,
      "aria-activedescendant": active,
    },
  };
}

/** The list, in a portal so the scrolling sheet cannot clip it. */
export function SuggestList({
  state,
  anchor,
  label,
}: {
  readonly state: ReturnType<typeof useSuggest>;
  readonly anchor: RefObject<HTMLElement | null>;
  readonly label: string;
}) {
  const [box, setBox] = useState<{
    left: number;
    width: number;
    top?: number;
    bottom?: number;
    maxHeight: number;
  } | null>(null);
  useLayoutEffect(() => {
    if (!state.open) return;
    const place = (): void => {
      const rect = anchor.current?.getBoundingClientRect();
      if (rect === undefined) return;
      // Below the input when there is room; otherwise above it, never taller than the space left.
      const below = window.innerHeight - rect.bottom - 12;
      const above = rect.top - 12;
      const flip = below < 160 && above > below;
      const width = Math.min(Math.max(rect.width, 340), window.innerWidth - 16);
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setBox(
        flip
          ? {
              left,
              width,
              bottom: window.innerHeight - rect.top + 2,
              maxHeight: Math.min(288, above),
            }
          : { left, width, top: rect.bottom + 2, maxHeight: Math.min(288, below) },
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [state.open, anchor]);
  if (!state.open || box === null) return null;
  return createPortal(
    <ul
      id={state.listId}
      role="listbox"
      aria-label={label}
      className="g-suggest"
      style={{
        left: box.left,
        top: box.top,
        bottom: box.bottom,
        minWidth: box.width,
        maxHeight: box.maxHeight,
      }}
      // Keeping the focus in the input: a click must not blur (and so commit) the text first.
      onMouseDown={(event) => event.preventDefault()}
    >
      {state.items.map((item, position) => (
        <li
          key={item.id}
          id={`${state.listId}-${position}`}
          role="option"
          aria-selected={position === state.index}
          aria-label={item.detail === undefined ? item.label : `${item.label}, ${item.detail}`}
          className="g-suggest__option"
          onClick={() => state.pick(item.id)}
        >
          <span className="g-suggest__main">
            <span className="g-suggest__label">{item.label}</span>
            {item.detail === undefined ? null : (
              <small className="g-suggest__detail">{item.detail}</small>
            )}
          </span>
          {item.chip}
          {item.trailing === undefined ? null : (
            <span className="g-suggest__trailing">{item.trailing}</span>
          )}
        </li>
      ))}
    </ul>,
    document.body,
  );
}
