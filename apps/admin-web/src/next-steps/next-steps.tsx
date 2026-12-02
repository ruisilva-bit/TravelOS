import {
  Button,
  CheckboxField,
  SectionHeading,
  StateMessage,
  ToastProvider,
} from "@travelos/design-system";
import type { AdminLeadPipelineV1 } from "@travelos/contracts/admin";
import { useEffect, useState } from "react";

import {
  AdminApiError,
  getAdminAcceptanceMessage,
  getAdminAgencyProfile,
  listAdminLeadQuotes,
  markAdminLeadDepositNotReceived,
  markAdminLeadDepositReceived,
} from "../api.js";
import { formatDate } from "../format.js";
import { ReadyMessageDialog } from "./ready-message-dialog.js";
import type { ReadyMessage } from "./ready-message-dialog.js";
import { useHasPermission } from "../permissions.js";
import { NO_DOCUMENT_PERMISSION, TravellerChecklist } from "./traveller-checklist.js";

export const TOO_MANY_LINKS_MESSAGE =
  "Há demasiados links ativos para este cliente. Revogue links antigos antes de criar outro.";

export const NO_IBAN_HINT = "Adicione o IBAN da agência nas Definições para o incluir na mensagem.";

const actionError = (error: unknown, denied: string): string => {
  if (error instanceof AdminApiError) {
    if (error.code === "ACCESS_DENIED") return denied;
    if (error.reason === "TOO_MANY_LINKS") return TOO_MANY_LINKS_MESSAGE;
    if (error.code === "CONFLICT") {
      return error.reason === "NO_ACCEPTED_QUOTE"
        ? "Ainda não existe uma proposta aceite para este pedido."
        : "Este pedido foi alterado por outra pessoa. Recarregue a página e tente de novo.";
    }
    if (error.code === "NETWORK_FAILURE" || error.code === "UNAVAILABLE") return error.message;
  }
  return "Não foi possível concluir a operação. Tente novamente.";
};

/** Won deal: stage GANHO or EM_OPERACAO, or (stage unknown or earlier) a quote that was accepted. */
const useIsWon = (
  leadId: string,
  stageType: string | undefined,
  enabled: boolean,
): { won: boolean; lookupFailed: boolean; retry: () => void } => {
  const byStage = stageType === "GANHO" || stageType === "EM_OPERACAO";
  const [accepted, setAccepted] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || byStage) return;
    let current = true;
    void listAdminLeadQuotes(leadId).then(
      (page) => {
        if (!current) return;
        setLookupFailed(false);
        setAccepted(page.items.some((quote) => quote.state === "ACCEPTED"));
      },
      (failure: unknown) => {
        if (!current) return;
        // Without permission to read quotes the deal simply is not shown as won; no error message.
        if (failure instanceof AdminApiError && failure.code === "ACCESS_DENIED") {
          setLookupFailed(false);
          setAccepted(false);
          return;
        }
        setLookupFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [leadId, enabled, byStage, attempt]);
  return {
    won: byStage || accepted,
    lookupFailed: !byStage && lookupFailed,
    retry: () => setAttempt((value) => value + 1),
  };
};

function NextStepsBody({
  leadId,
  depositReceivedAt,
  onChanged,
  onAuthenticationRequired,
}: {
  readonly leadId: string;
  readonly depositReceivedAt: string | null;
  readonly onChanged: () => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<ReadyMessage | null>(null);
  const [noIban, setNoIban] = useState(false);
  const canSeeDocuments = useHasPermission("traveller.view_sensitive");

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
      onChanged();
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
            depositReceivedAt !== null
              ? `Marcado em ${formatDate(depositReceivedAt)}.`
              : "Marque quando o cliente pagar o sinal."
          }
          checked={depositReceivedAt !== null}
          disabled={busy}
          onChange={(event) => void toggleDeposit(event.target.checked)}
        />
        <Button variant="secondary" disabled={busy} onClick={() => void openMessage()}>
          Mensagem para o cliente
        </Button>
      </div>
      <h3 className="ns-subheading">Viajantes</h3>
      {canSeeDocuments === false ? (
        <StateMessage>{NO_DOCUMENT_PERMISSION}</StateMessage>
      ) : (
        <TravellerChecklist leadId={leadId} onAuthenticationRequired={onAuthenticationRequired} />
      )}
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

/** "Próximos passos" of a pedido once the customer accepted the proposal. */
export function NextSteps({
  leadId,
  pipeline,
  qualified,
  onChanged,
  onAuthenticationRequired,
}: {
  readonly leadId: string;
  readonly pipeline: AdminLeadPipelineV1 | null;
  readonly qualified: boolean;
  readonly onChanged: () => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const { won, lookupFailed, retry } = useIsWon(leadId, pipeline?.stageType, qualified);
  if (!won) {
    return lookupFailed ? (
      <StateMessage
        action={
          <Button variant="ghost" onClick={retry}>
            Tentar de novo
          </Button>
        }
      >
        Não foi possível verificar se a proposta foi aceite.
      </StateMessage>
    ) : null;
  }
  return (
    <section className="ns-section" aria-labelledby="lead-next-steps-heading">
      <SectionHeading id="lead-next-steps-heading" title="Próximos passos" />
      <ToastProvider>
        <NextStepsBody
          leadId={leadId}
          depositReceivedAt={pipeline?.depositReceivedAt ?? null}
          onChanged={onChanged}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      </ToastProvider>
    </section>
  );
}
