import { Button, Dialog } from "@travelos/design-system";
import type { FormDraftV1, FormFieldV1 } from "@travelos/contracts/admin";
import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";

import { FieldEditor } from "./field-editor.js";
import { isFixedField, moveField, removeField } from "./form-draft.js";
import { FIELD_ROLE_LABELS, FIELD_TYPE_LABELS, FIXED_FIELD_TOOLTIP } from "./form-labels.js";

function LockIcon() {
  return (
    <span
      className="fb-lock"
      role="img"
      aria-label={FIXED_FIELD_TOOLTIP}
      title={FIXED_FIELD_TOOLTIP}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <path
          fill="currentColor"
          d="M8 1a3.5 3.5 0 0 0-3.5 3.5V6H4a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-.5V4.5A3.5 3.5 0 0 0 8 1Zm2 5H6V4.5a2 2 0 1 1 4 0V6Z"
        />
      </svg>
    </span>
  );
}

/** The ordered fields. Free fields move by dragging, Alt+Up/Down or the arrow buttons; fixed ones stay put. */
export function FieldList({
  draft,
  selectedKey,
  onSelect,
  onChange,
}: {
  readonly draft: FormDraftV1;
  readonly selectedKey: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly onChange: (draft: FormDraftV1) => void;
}) {
  const [removing, setRemoving] = useState<FormFieldV1 | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The row to give the focus back to after a move. State, not a ref: only the render that also holds the new
  // order acts on it. A ref would be used up by an effect left over from the render before the move, which
  // focuses the row just before the browser moves it in the DOM and so loses the focus.
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const list = useRef<HTMLOListElement | null>(null);

  // A moved row is a new place in the DOM; give the focus back to the same row's button.
  useEffect(() => {
    if (focusKey === null) return;
    list.current?.querySelector<HTMLElement>(`[data-field-select="${focusKey}"]`)?.focus();
    setFocusKey(null);
  }, [draft, focusKey]);

  const move = (index: number, to: number): void => {
    const field = draft.fields[index];
    const next = moveField(draft, index, to);
    if (field === undefined || next === draft) return;
    setFocusKey(field.key);
    setAnnouncement(
      `«${field.label}» passou para a posição ${String(to + 1)} de ${String(draft.fields.length)}.`,
    );
    onChange(next);
  };

  const onKeyDown = (event: KeyboardEvent, index: number): void => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    move(index, index + (event.key === "ArrowUp" ? -1 : 1));
  };

  return (
    <>
      <ol className="fb-fields" ref={list}>
        {draft.fields.map((field, index) => {
          const fixed = isFixedField(field.key);
          const open = selectedKey === field.key;
          return (
            <li
              key={field.key}
              className={`fb-field${open ? " fb-field--open" : ""}${dragFrom === index ? " fb-field--drag" : ""}`}
              draggable={!fixed}
              onDragStart={(event) => {
                setDragFrom(index);
                event.dataTransfer?.setData("text/plain", field.key);
              }}
              onDragOver={(event) => {
                if (dragFrom !== null && !fixed) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragFrom !== null) move(dragFrom, index);
                setDragFrom(null);
              }}
              onDragEnd={() => setDragFrom(null)}
            >
              <div className="fb-field__row">
                {fixed ? (
                  <LockIcon />
                ) : (
                  <span className="fb-grip" aria-hidden="true">
                    ⠿
                  </span>
                )}
                <button
                  type="button"
                  className="fb-field__select"
                  data-field-select={field.key}
                  aria-expanded={open}
                  aria-label={`${field.label}. ${FIELD_TYPE_LABELS[field.type]}${field.required ? ", obrigatório" : ""}`}
                  onClick={() => onSelect(open ? null : field.key)}
                  onKeyDown={(event) => onKeyDown(event, index)}
                >
                  <span className="fb-field__label">{field.label}</span>
                  <span className="fb-field__meta">
                    {FIELD_TYPE_LABELS[field.type]}
                    {field.required ? " · obrigatório" : ""}
                    {field.role === undefined ? "" : ` · ${FIELD_ROLE_LABELS[field.role]}`}
                  </span>
                </button>
                {fixed ? null : (
                  <span className="fb-field__actions">
                    <Button
                      variant="ghost"
                      aria-label={`Subir ${field.label}`}
                      disabled={index === 0 || isFixedField(draft.fields[index - 1]?.key ?? "")}
                      onClick={() => move(index, index - 1)}
                    >
                      ↑
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Descer ${field.label}`}
                      disabled={index === draft.fields.length - 1}
                      onClick={() => move(index, index + 1)}
                    >
                      ↓
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Remover ${field.label}`}
                      onClick={() => setRemoving(field)}
                    >
                      Remover
                    </Button>
                  </span>
                )}
              </div>
              {open ? <FieldEditor field={field} draft={draft} onChange={onChange} /> : null}
            </li>
          );
        })}
      </ol>
      <p className="fb-sr" role="status">
        {announcement}
      </p>
      {removing === null ? null : (
        <Dialog
          open
          title="Remover campo"
          description={`O campo «${removing.label}» deixa de aparecer no formulário. As respostas já recebidas mantêm-se.`}
          confirmLabel="Remover campo"
          tone="danger"
          onClose={() => setRemoving(null)}
          onConfirm={() => {
            onChange(removeField(draft, removing.key));
            if (selectedKey === removing.key) onSelect(null);
            setRemoving(null);
          }}
        />
      )}
    </>
  );
}
