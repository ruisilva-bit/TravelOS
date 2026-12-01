import { formatMoney } from "@travelos/design-system";
import { useState } from "react";
import type { DragEvent } from "react";

import { minorToDecimal } from "../quote-format.js";
import { BoardCardView } from "./board-card.js";
import type { BoardStage } from "./pipeline-labels.js";

/** Total of the cards' quote values, one figure per currency (money is never mixed across currencies). */
export const columnTotals = (stage: BoardStage): readonly string[] => {
  const totals = new Map<string, bigint>();
  for (const card of stage.cards) {
    if (card.valueMinor === null || card.valueCurrencyCode === null) continue;
    totals.set(
      card.valueCurrencyCode,
      (totals.get(card.valueCurrencyCode) ?? 0n) + BigInt(card.valueMinor),
    );
  }
  return [...totals].map(([currency, minor]) =>
    formatMoney(minorToDecimal(minor.toString(), currency), currency),
  );
};

export interface BoardColumnProps {
  readonly stage: BoardStage;
  readonly stages: readonly BoardStage[];
  readonly draggingLeadId: string | null;
  readonly mobileActive: boolean;
  readonly onDragStart: (leadId: string, event: DragEvent<HTMLElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDropCard: (toStageId: string) => void;
  readonly onMove: (leadId: string, toStageId: string, refocus?: boolean) => void;
}

export function BoardColumn({
  stage,
  stages,
  draggingLeadId,
  mobileActive,
  onDragStart,
  onDragEnd,
  onDropCard,
  onMove,
}: BoardColumnProps) {
  const [over, setOver] = useState(false);
  const totals = columnTotals(stage);
  const count = stage.cards.length;

  return (
    <section
      className={`pb-col${over ? " pb-col--over" : ""}`}
      aria-label={stage.name}
      data-mobile-active={mobileActive}
      onDragOver={(event) => {
        if (draggingLeadId === null) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        // Moving over a card inside the column also fires dragleave; ignore it to avoid flicker.
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        if (draggingLeadId !== null) onDropCard(stage.id);
      }}
    >
      <header className="pb-col__head" style={{ borderTopColor: stage.color }}>
        <h2 className="pb-col__title">{stage.name}</h2>
        <span
          className="pb-col__count"
          aria-label={`${String(count)} ${count === 1 ? "pedido" : "pedidos"}`}
        >
          {count}
        </span>
        {totals.length === 0 ? null : <span className="pb-col__total">{totals.join(" · ")}</span>}
      </header>
      <div className="pb-col__body">
        {count === 0 ? <p className="pb-col__empty">Sem pedidos nesta etapa.</p> : null}
        {stage.cards.map((card) => (
          <BoardCardView
            key={card.leadId}
            card={card}
            stages={stages}
            stageId={stage.id}
            dragging={draggingLeadId === card.leadId}
            onDragStart={(event) => onDragStart(card.leadId, event)}
            onDragEnd={onDragEnd}
            onMove={(toStageId, refocus) => onMove(card.leadId, toStageId, refocus)}
          />
        ))}
      </div>
    </section>
  );
}
