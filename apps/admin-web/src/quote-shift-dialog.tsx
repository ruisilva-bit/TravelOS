import { Button, Dialog } from "@travelos/design-system";

import { formatDate } from "./format.js";

export interface ShiftPrompt {
  readonly next: string;
  readonly days: number;
}

/** A new start date: offer to move every service date by the same number of days. */
export function QuoteShiftDialog({
  prompt,
  startDate,
  onClose,
  onShift,
  onOnlyStart,
}: {
  readonly prompt: ShiftPrompt | null;
  readonly startDate: string | null;
  readonly onClose: () => void;
  readonly onShift: (days: number) => void;
  readonly onOnlyStart: (next: string) => void;
}) {
  const signed =
    prompt === null ? "" : `${prompt.days > 0 ? "+" : "−"}${String(Math.abs(prompt.days))}`;
  return (
    <Dialog
      open={prompt !== null}
      title={`Deslocar também as datas dos serviços (${signed} dias)?`}
      description={
        prompt === null
          ? undefined
          : `A partida passa de ${formatDate(startDate ?? "")} para ${formatDate(prompt.next)}. Se deslocar, a data de regresso e as datas de todas as linhas mudam o mesmo número de dias.`
      }
      confirmLabel="Deslocar tudo"
      cancelLabel="Cancelar"
      onClose={onClose}
      onConfirm={() => {
        onClose();
        if (prompt !== null) onShift(prompt.days);
      }}
    >
      <Button
        onClick={() => {
          onClose();
          if (prompt !== null) onOnlyStart(prompt.next);
        }}
      >
        Só mudar a partida
      </Button>
    </Dialog>
  );
}
