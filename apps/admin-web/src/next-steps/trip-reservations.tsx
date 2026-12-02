import {
  Button,
  Dialog,
  SectionHeading,
  StateMessage,
  StatusPill,
  TextField,
  useToast,
} from "@travelos/design-system";
import type { StatusTone } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { AdminApiError, confirmAdminReservation, unconfirmAdminReservation } from "../api.js";
import type { getAdminTripWorkspace } from "../api.js";

type Reservation = NonNullable<
  Awaited<ReturnType<typeof getAdminTripWorkspace>>["reservations"]
>[number];

export const MAX_LOCALIZADOR = 60;
export const RESERVATION_STALE_MESSAGE =
  "Esta reserva foi alterada por outra pessoa. Atualize a página e tente de novo.";

const stateLabel: Record<Reservation["state"], string> = {
  PROVISIONAL: "Por confirmar",
  HELD: "Em espera",
  CONFIRMED: "Confirmada",
  USED: "Utilizada",
  CANCELLED: "Cancelada",
  FAILED: "Falhou",
};
const stateTone: Record<Reservation["state"], StatusTone> = {
  PROVISIONAL: "warning",
  HELD: "info",
  CONFIRMED: "success",
  USED: "neutral",
  CANCELLED: "neutral",
  FAILED: "danger",
};

const errorText = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.code === "CONFLICT") {
      return error.reason === "INVALID_STATE"
        ? "A reserva já não está num estado que permita esta ação. Atualize a página."
        : RESERVATION_STALE_MESSAGE;
    }
    if (error.code === "ACCESS_DENIED") return "Não tem permissão para alterar reservas.";
    if (error.code === "NETWORK_FAILURE" || error.code === "UNAVAILABLE") return error.message;
  }
  return "Não foi possível guardar. Tente novamente.";
};

/** Supplier reservations of a trip: confirm with the supplier's locator, or undo. Needs a ToastProvider. */
export function TripReservations({
  tripId,
  reservations,
  onAuthenticationRequired,
}: {
  readonly tripId: string;
  /** Absent when the user may not see reservations. */
  readonly reservations: readonly Reservation[] | undefined;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [items, setItems] = useState<readonly Reservation[]>(reservations ?? []);
  useEffect(() => setItems(reservations ?? []), [reservations]);
  const [confirming, setConfirming] = useState<Reservation | null>(null);
  const [undoing, setUndoing] = useState<Reservation | null>(null);
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = (updated: {
    id: string;
    state: Reservation["state"];
    supplierReference: string;
    lockVersion: string;
  }): void =>
    setItems((current) =>
      current.map((item) =>
        item.id === updated.id
          ? {
              ...item,
              state: updated.state,
              supplierReference: updated.supplierReference,
              lockVersion: updated.lockVersion,
            }
          : item,
      ),
    );

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  };

  const trimmed = reference.trim();
  const referenceError =
    trimmed.length > MAX_LOCALIZADOR
      ? `No máximo ${String(MAX_LOCALIZADOR)} caracteres.`
      : undefined;

  const confirm = async (): Promise<void> => {
    const target = confirming;
    if (target === null || trimmed === "" || referenceError !== undefined) return;
    await run(async () => {
      apply(
        await confirmAdminReservation(tripId, target.id, {
          expectedLockVersion: target.lockVersion,
          supplierReference: trimmed,
        }),
      );
      setConfirming(null);
      notify("Reserva confirmada.", "success");
    });
  };

  const undo = async (): Promise<void> => {
    const target = undoing;
    if (target === null) return;
    await run(async () => {
      apply(
        await unconfirmAdminReservation(tripId, target.id, {
          expectedLockVersion: target.lockVersion,
        }),
      );
      setUndoing(null);
      notify("Confirmação anulada.", "success");
    });
  };

  if (reservations === undefined) return null;
  return (
    <section className="ns-section" aria-labelledby="trip-reservations-heading">
      <SectionHeading id="trip-reservations-heading" title="Reservas" />
      {items.length === 0 ? (
        <StateMessage>Esta viagem ainda não tem reservas a fornecedores.</StateMessage>
      ) : (
        <ul className="ns-list">
          {items.map((reservation) => (
            <li className="ns-reservation" key={reservation.id}>
              <div className="ns-reservation__main">
                <strong>{reservation.supplierName}</strong>
                <span className="ns-muted">
                  {reservation.supplierReference === ""
                    ? "Sem localizador"
                    : `Localizador ${reservation.supplierReference}`}
                </span>
              </div>
              <StatusPill tone={stateTone[reservation.state]}>
                {stateLabel[reservation.state]}
              </StatusPill>
              {reservation.state === "PROVISIONAL" || reservation.state === "HELD" ? (
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setReference(reservation.supplierReference);
                    setError(null);
                    setConfirming(reservation);
                  }}
                >
                  Confirmar
                </Button>
              ) : null}
              {reservation.state === "CONFIRMED" ? (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setUndoing(reservation);
                  }}
                >
                  Anular confirmação
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={confirming !== null}
        title="Confirmar reserva"
        description={
          confirming === null ? "" : `Indique o localizador dado por ${confirming.supplierName}.`
        }
        confirmLabel="Confirmar reserva"
        busy={busy}
        confirmDisabled={trimmed === "" || referenceError !== undefined}
        onClose={() => setConfirming(null)}
        onConfirm={() => void confirm()}
      >
        {error === null ? null : (
          <StateMessage tone="error" role="alert">
            {error}
          </StateMessage>
        )}
        <TextField
          label="Localizador"
          value={reference}
          maxLength={MAX_LOCALIZADOR + 20}
          error={referenceError}
          hint={trimmed === "" ? "Obrigatório." : undefined}
          autoComplete="off"
          onChange={(event) => setReference(event.target.value)}
        />
      </Dialog>
      <Dialog
        open={undoing !== null}
        title="Anular confirmação?"
        description="A reserva volta a «Por confirmar». O localizador fica guardado."
        confirmLabel="Anular confirmação"
        tone="danger"
        busy={busy}
        onClose={() => setUndoing(null)}
        onConfirm={() => void undo()}
      >
        {error === null ? null : (
          <StateMessage tone="error" role="alert">
            {error}
          </StateMessage>
        )}
      </Dialog>
    </section>
  );
}
