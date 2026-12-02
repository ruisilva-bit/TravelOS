import {
  Button,
  CheckboxField,
  SectionHeading,
  StateMessage,
  ToastProvider,
} from "@travelos/design-system";
import { useEffect, useState } from "react";

import {
  AdminApiError,
  getAdminAcceptanceMessage,
  getAdminAgencyProfile,
  getAdminPipelineBoard,
  listAdminLeadQuotes,
  markAdminLeadDepositNotReceived,
  markAdminLeadDepositReceived,
} from "../api.js";
import { formatDate } from "../format.js";
import { ReadyMessageDialog } from "./ready-message-dialog.js";
import type { ReadyMessage } from "./ready-message-dialog.js";
import { TravellerChecklist } from "./traveller-checklist.js";

export const NO_IBAN_HINT = "Adicione o IBAN da agência nas Definições para o incluir na mensagem.";

const actionError = (error: unknown, denied: string): string => {
  if (error instanceof AdminApiError) {
    if (error.code === "ACCESS_DENIED") return denied;
    if (error.code === "CONFLICT") {
      return error.reason === "NO_ACCEPTED_QUOTE"
        ? "Ainda não existe uma proposta aceite para este pedido."
        : "Este pedido foi alterado por outra pessoa. Recarregue a página e tente de novo.";
    }
    if (error.code === "NETWORK_FAILURE" || error.code === "UNAVAILABLE") return error.message;
  }
  return "Não foi possível concluir a operação. Tente novamente.";
};

/** Lead is a won deal when its pipeline stage is GANHO or EM_OPERACAO, or a quote was accepted. */
const useIsWon = (leadId: string, enabled: boolean): boolean => {
  const [won, setWon] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    void listAdminLeadQuotes(leadId).then(
      (page) => {
        if (current && page.items.some((quote) => quote.state === "ACCEPTED")) setWon(true);
      },
      () => undefined,
    );
    void getAdminPipelineBoard().then(
      (board) => {
        if (!current) return;
        const stage = board.stages.find((item) =>
          item.cards.some((card) => card.leadId === leadId),
        );
        if (stage?.type === "GANHO" || stage?.type === "EM_OPERACAO") setWon(true);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [leadId, enabled]);
  return won;
};

function NextStepsBody({
  leadId,
  onAuthenticationRequired,
}: {
  readonly leadId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  const [deposit, setDeposit] = useState<{ received: boolean; at: string | null }>({
    received: false,
    at: null,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<ReadyMessage | null>(null);
  const [noIban, setNoIban] = useState(false);

  const fail = (failure: unknown, denied: string): void => {
    if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
      onAuthenticationRequired();
    }
    setError(actionError(failure, denied));
  };

  const toggleDeposit = async (received: boolean): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      if (received) await markAdminLeadDepositReceived(leadId);
      else await markAdminLeadDepositNotReceived(leadId);
      setDeposit({ received, at: received ? new Date().toISOString() : null });
    } catch (failure) {
      fail(failure, "Não tem permissão para marcar o sinal.");
    } finally {
      setBusy(false);
    }
  };

  const openMessage = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const [ready, profile] = await Promise.all([
        getAdminAcceptanceMessage(leadId),
        getAdminAgencyProfile().catch(() => null),
      ]);
      setNoIban(profile !== null && profile.iban === null);
      setMessage(ready);
    } catch (failure) {
      fail(failure, "Não tem permissão para preparar a mensagem ao cliente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <div className="ns-step">
        <CheckboxField
          label="Sinal recebido"
          hint={
            deposit.received && deposit.at !== null
              ? `Marcado em ${formatDate(deposit.at)}.`
              : "Marque quando o cliente pagar o sinal."
          }
          checked={deposit.received}
          disabled={busy}
          onChange={(event) => void toggleDeposit(event.target.checked)}
        />
        <Button variant="secondary" disabled={busy} onClick={() => void openMessage()}>
          Mensagem para o cliente
        </Button>
      </div>
      <h3 className="ns-subheading">Viajantes</h3>
      <TravellerChecklist leadId={leadId} onAuthenticationRequired={onAuthenticationRequired} />
      {message === null ? null : (
        <ReadyMessageDialog
          title="Mensagem para o cliente"
          description="Proposta aceite: dados de pagamento e link para o cliente preencher os dados dos viajantes."
          message={message}
          hint={noIban ? NO_IBAN_HINT : null}
          onClose={() => setMessage(null)}
        />
      )}
    </>
  );
}

/** "Próximos passos" of a qualified lead once the customer accepted the proposal. */
export function NextSteps({
  leadId,
  qualified,
  onAuthenticationRequired,
}: {
  readonly leadId: string;
  readonly qualified: boolean;
  readonly onAuthenticationRequired: () => void;
}) {
  const won = useIsWon(leadId, qualified);
  if (!won) return null;
  return (
    <section className="ns-section" aria-labelledby="lead-next-steps-heading">
      <SectionHeading id="lead-next-steps-heading" title="Próximos passos" />
      <ToastProvider>
        <NextStepsBody leadId={leadId} onAuthenticationRequired={onAuthenticationRequired} />
      </ToastProvider>
    </section>
  );
}
