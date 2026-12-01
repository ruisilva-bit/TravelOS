import { formatMoney } from "@travelos/design-system";
import type { DragEvent, KeyboardEvent } from "react";

import { formatDate } from "../format.js";
import { minorToDecimal } from "../quote-format.js";
import { daysInStageText, TAG_LABELS } from "./pipeline-labels.js";
import type { BoardCard, BoardStage } from "./pipeline-labels.js";

const tagTone = (tag: string): string =>
  tag === "FOLLOW_UP_DUE" ? "danger" : tag === "POSSIBLE_DUPLICATE" ? "warning" : "info";

export interface BoardCardProps {
  readonly card: BoardCard;
  readonly stages: readonly BoardStage[];
  readonly stageId: string;
  readonly dragging: boolean;
  readonly onDragStart: (event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onMove: (toStageId: string, refocus?: boolean) => void;
}

/** One request on the board. Drag it, press Alt+Left/Right, or use the "Mover para" list on touch screens. */
export function BoardCardView({
  card,
  stages,
  stageId,
  dragging,
  onDragStart,
  onDragEnd,
  onMove,
}: BoardCardProps) {
  const index = stages.findIndex((stage) => stage.id === stageId);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (!event.altKey || event.target !== event.currentTarget) return;
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const target = stages[index + step];
    if (step === 0 || target === undefined) return;
    event.preventDefault();
    onMove(target.id, true);
  };
  const dates =
    card.startDate !== null && card.endDate !== null
      ? `${formatDate(card.startDate)} – ${formatDate(card.endDate)}`
      : "Sem datas";

  return (
    <article
      className={`pb-card${dragging ? " pb-card--dragging" : ""}`}
      aria-label={`Pedido de ${card.customerName}`}
      data-lead-id={card.leadId}
      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
      tabIndex={0}
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onKeyDown={onKeyDown}
    >
      <a
        className="pb-card__name"
        href={`#/leads/${encodeURIComponent(card.leadId)}`}
        draggable={false}
      >
        {card.customerName}
      </a>
      {card.destination === null ? null : (
        <p className="pb-card__destination">{card.destination}</p>
      )}
      <p className="pb-card__dates">{dates}</p>
      <div className="pb-card__meta">
        <span className="pb-card__days">{daysInStageText(card.daysInStage)}</span>
        {card.valueMinor !== null && card.valueCurrencyCode !== null ? (
          <span className="pb-card__value">
            {formatMoney(
              minorToDecimal(card.valueMinor, card.valueCurrencyCode),
              card.valueCurrencyCode,
            )}
          </span>
        ) : null}
      </div>
      {card.tags.length === 0 ? null : (
        <ul className="pb-card__tags">
          {card.tags.map((tag) => (
            <li key={tag} className={`pb-tag pb-tag--${tagTone(tag)}`}>
              {TAG_LABELS[tag] ?? tag}
            </li>
          ))}
        </ul>
      )}
      {card.tags.includes("POSSIBLE_DUPLICATE") ? (
        <a
          className="pb-card__review"
          href={`#/leads/${encodeURIComponent(card.leadId)}`}
          draggable={false}
        >
          Rever duplicado
        </a>
      ) : null}
      <label className="pb-card__move">
        <span className="sr-only">{`Mover ${card.customerName} para`}</span>
        <select
          aria-label={`Mover ${card.customerName} para`}
          value={stageId}
          onChange={(event) => {
            if (event.target.value !== stageId) onMove(event.target.value);
          }}
        >
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {stage.name}
            </option>
          ))}
        </select>
      </label>
    </article>
  );
}
