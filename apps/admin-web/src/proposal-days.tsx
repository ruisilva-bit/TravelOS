import {
  Button,
  CategoryChip,
  Dialog,
  MenuButton,
  TextArea,
  TextField,
} from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";

import { formatDate } from "./format.js";
import { linesOnDay } from "./proposal-content.js";
import { categoryTone } from "./quote-format.js";
import type { QuoteDetail, QuoteLine } from "./quote-format.js";

type Day = QuoteDetail["days"][number];
interface Dragged {
  readonly line: QuoteLine;
  readonly from: Day;
}

export const DAY_AUTOSAVE_MS = 800;

interface DayEditorProps {
  readonly day: Day;
  readonly days: readonly Day[];
  readonly detail: QuoteDetail;
  readonly editable: boolean;
  readonly dragged: Dragged | null;
  readonly onSave: (day: Day, title: string, description: string | null) => void;
  readonly onResetDay: (day: Day) => void;
  readonly onMoveLine: (line: QuoteLine, from: Day, to: Day) => void;
  readonly onDragLine: (dragged: Dragged | null) => void;
}

/** One day, always editable: title and text save by themselves a moment after typing stops. */
function DayEditor({
  day,
  days,
  detail,
  editable,
  dragged,
  onSave,
  onResetDay,
  onMoveLine,
  onDragLine,
}: DayEditorProps) {
  const [title, setTitle] = useState(day.title);
  const [description, setDescription] = useState(day.description ?? "");
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ title, description, day, onSave });
  latest.current = { title, description, day, onSave };
  const [over, setOver] = useState(false);
  const number = String(day.dayIndex + 1);
  const valid = title.trim() !== "";
  const chips = linesOnDay(detail.lines, day.date);

  useEffect(() => {
    if (!dirty.current) {
      setTitle(day.title);
      setDescription(day.description ?? "");
    }
  }, [day.title, day.description]);

  const flush = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return;
    const { title: t, description: d, day: current, onSave: save } = latest.current;
    if (t.trim() === "") return;
    dirty.current = false;
    save(current, t.trim(), d.trim() === "" ? null : d.trim());
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  const edit = (next: () => void): void => {
    next();
    dirty.current = true;
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, DAY_AUTOSAVE_MS);
  };
  useEffect(() => () => flushRef.current(), []);

  return (
    <li
      className={over ? "pe-day pe-day--over" : "pe-day"}
      aria-label={`Dia ${number}`}
      onDragOver={(event) => {
        if (dragged === null) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        setOver(false);
        if (dragged === null) return;
        event.preventDefault();
        if (dragged.from.dayIndex !== day.dayIndex) onMoveLine(dragged.line, dragged.from, day);
        onDragLine(null);
      }}
    >
      <div className="pe-day__head">
        <span className="pe-day__date">
          <span className="pe-day__index">Dia {number}</span>
          <time dateTime={day.date}>{formatDate(day.date)}</time>
        </span>
        {editable ? (
          <Button
            variant="ghost"
            aria-label={`Repor sugestão do dia ${number}`}
            onClick={() => onResetDay(day)}
          >
            Repor sugestão
          </Button>
        ) : null}
      </div>
      <div className="pe-day__form">
        <TextField
          label={`Título do dia ${number}`}
          value={title}
          maxLength={120}
          disabled={!editable}
          error={valid ? undefined : "Indique um título."}
          onChange={(event) => edit(() => setTitle(event.target.value))}
          onBlur={flush}
        />
        <TextArea
          label={`Descrição do dia ${number}`}
          value={description}
          maxLength={2000}
          rows={3}
          disabled={!editable}
          onChange={(event) => edit(() => setDescription(event.target.value))}
          onBlur={flush}
        />
      </div>
      {chips.length > 0 ? (
        <ul className="pe-day__chips" aria-label={`Serviços do dia ${number}`}>
          {chips.map((line) => (
            <li
              key={line.id}
              draggable={editable}
              onDragStart={(event) => {
                event.dataTransfer.setData("text/plain", line.id);
                onDragLine({ line, from: day });
              }}
              onDragEnd={() => onDragLine(null)}
            >
              <CategoryChip tone={categoryTone(line.category)}>{line.service}</CategoryChip>
              {editable && days.length > 1 ? (
                <MenuButton
                  label={`Mover ${line.service} para outro dia`}
                  items={days
                    .filter((other) => other.dayIndex !== day.dayIndex)
                    .map((other) => ({
                      key: String(other.dayIndex),
                      label: `Mover para o dia ${String(other.dayIndex + 1)} (${formatDate(other.date)})`,
                      onSelect: () => onMoveLine(line, day, other),
                    }))}
                >
                  Mover…
                </MenuButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Programa dia-a-dia: every day editable at once; services move between days. */
export function ProposalDays({
  detail,
  editable,
  onSaveDay,
  onReset,
  onResetDay,
  onMoveLine,
}: {
  readonly detail: QuoteDetail;
  readonly editable: boolean;
  readonly onSaveDay: (day: Day, title: string, description: string | null) => void;
  readonly onReset: () => void;
  readonly onResetDay: (day: Day) => void;
  readonly onMoveLine: (line: QuoteLine, from: Day, to: Day) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [dragged, setDragged] = useState<Dragged | null>(null);
  return (
    <div className="pe-form">
      <p className="pe-hint">
        O programa é gerado das datas das linhas. Edite o título e o texto de qualquer dia (grava
        sozinho) e mude um serviço de dia arrastando-o ou com «Mover…»: as datas desse serviço mudam
        também.
      </p>
      {detail.days.length === 0 ? (
        <p className="pe-hint">Defina as datas da viagem para gerar o programa.</p>
      ) : (
        <ol className="pe-days">
          {detail.days.map((day) => (
            <DayEditor
              key={day.dayIndex}
              day={day}
              days={detail.days}
              detail={detail}
              editable={editable}
              dragged={dragged}
              onSave={onSaveDay}
              onResetDay={onResetDay}
              onMoveLine={onMoveLine}
              onDragLine={setDragged}
            />
          ))}
        </ol>
      )}
      {editable ? (
        <div>
          <Button onClick={() => setConfirming(true)}>Repor sugestões</Button>
        </div>
      ) : null}
      <Dialog
        open={confirming}
        tone="danger"
        title="Repor sugestões do programa?"
        description="Os títulos e descrições que editou voltam às sugestões automáticas, em todos os dias."
        confirmLabel="Repor sugestões"
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          onReset();
        }}
      />
    </div>
  );
}
