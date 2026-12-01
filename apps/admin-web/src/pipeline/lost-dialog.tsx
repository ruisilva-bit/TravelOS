import { Dialog, Select, StateMessage, TextArea } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { AdminApiError, listAdminLostReasons, markAdminLeadLost } from "../api.js";
import type { BoardCard } from "./pipeline-labels.js";

type Reason = Awaited<ReturnType<typeof listAdminLostReasons>>["reasons"][number];

export interface LostDialogProps {
  readonly card: BoardCard;
  readonly onClose: () => void;
  /** The lead was marked lost; the board should reload. */
  readonly onDone: () => void;
  /** Someone else changed the request first: show the notice and reload. */
  readonly onStale: () => void;
  readonly onAuthenticationRequired: () => void;
}

export function LostDialog({
  card,
  onClose,
  onDone,
  onStale,
  onAuthenticationRequired,
}: LostDialogProps) {
  const [reasons, setReasons] = useState<readonly Reason[] | null>(null);
  const [reasonId, setReasonId] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void listAdminLostReasons().then(
      (result) => {
        if (current) setReasons(result.reasons.filter((reason) => !reason.archived));
      },
      (failure: unknown) => {
        if (!current) return;
        if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
          onAuthenticationRequired();
          return;
        }
        setReasons([]);
        setError("Não foi possível carregar os motivos. Tente novamente.");
      },
    );
    return () => {
      current = false;
    };
  }, [onAuthenticationRequired]);

  const confirm = async (): Promise<void> => {
    if (reasonId === "") {
      setError("Escolha o motivo da perda.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const trimmed = note.trim();
      await markAdminLeadLost(card.leadId, {
        lostReasonId: reasonId,
        expectedLockVersion: card.lockVersion,
        ...(trimmed === "" ? {} : { note: trimmed }),
      });
      onDone();
    } catch (failure) {
      if (failure instanceof AdminApiError) {
        if (failure.code === "AUTHENTICATION_REQUIRED") return onAuthenticationRequired();
        if (failure.reason === "STALE" || failure.status === 409) return onStale();
        if (failure.reason === "NO_TARGET") {
          setError("Não existe nenhuma etapa «Perdido» ativa. Crie-a nas definições das etapas.");
          return;
        }
      }
      setError("Não foi possível marcar o pedido como perdido. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Marcar como perdido"
      description={`Indique porque o pedido de ${card.customerName} não avançou.`}
      confirmLabel="Marcar como perdido"
      tone="danger"
      busy={busy}
      onClose={onClose}
      onConfirm={() => void confirm()}
    >
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <Select label="Motivo" value={reasonId} onChange={(event) => setReasonId(event.target.value)}>
        <option value="">{reasons === null ? "A carregar…" : "Escolha um motivo"}</option>
        {(reasons ?? []).map((reason) => (
          <option key={reason.id} value={reason.id}>
            {reason.label}
          </option>
        ))}
      </Select>
      <TextArea
        label="Nota (opcional)"
        rows={3}
        maxLength={500}
        value={note}
        onChange={(event) => setNote(event.target.value)}
      />
    </Dialog>
  );
}
