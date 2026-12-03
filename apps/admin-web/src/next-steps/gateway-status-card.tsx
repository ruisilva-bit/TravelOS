import { Button, Card, StateMessage, StatusPill, useToast } from "@travelos/design-system";
import { useCallback, useEffect, useState } from "react";

import { AdminApiError, getAdminGatewayStatus, retryAdminGatewayDeadLetters } from "../api.js";
import type { getAdminGatewayStatus as GetStatus } from "../api.js";
import { useHasPermission } from "../permissions.js";
import { formatDateTimeMedium } from "../format.js";

type Status = Awaited<ReturnType<typeof GetStatus>>;

/** The website deletes customer uploads after 30 days: warn from day 25. */
export const UPLOAD_WARNING_SECONDS = 25 * 24 * 60 * 60;

const errorLabel: Record<NonNullable<Status["lastError"]>, string> = {
  REMOTE_UNAVAILABLE: "O site não respondeu.",
  REMOTE_REJECTED: "O site recusou o pedido.",
  LOCAL_UNAVAILABLE: "Falha na base de dados local.",
  DOCUMENT_KEY_MISSING:
    "A chave dos documentos não está disponível: os carregamentos dos clientes ficam em espera.",
};

/** Why the site could not be reached, when the sync knows (first-setup debugging). */
const detailLabel: Record<string, string> = {
  TLS_ERROR: "Problema com o certificado (TLS): confirme o ficheiro da CA do Supabase.",
  AUTH_FAILED: "Utilizador ou senha recusados: confirme o URL de ligação.",
  HOST_UNREACHABLE: "Servidor não encontrado ou inacessível: confirme o endereço e a rede.",
  TIMEOUT: "A ligação demorou demasiado.",
  CONNECTION_RESET: "A ligação foi interrompida.",
  TOO_MANY_CONNECTIONS: "O Supabase recusou por excesso de ligações.",
};

/** Read-only state of the website sync. Needs a ToastProvider. */
export function GatewayStatusCard({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [state, setState] = useState<"loading" | "denied" | "error" | "ready">("loading");
  const [busy, setBusy] = useState(false);
  const canRetry = useHasPermission("agency.manage_settings");

  const load = useCallback(async (): Promise<void> => {
    try {
      setStatus(await getAdminGatewayStatus());
      setState("ready");
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      setState(
        failure instanceof AdminApiError && failure.code === "ACCESS_DENIED" ? "denied" : "error",
      );
    }
  }, [onAuthenticationRequired]);

  useEffect(() => {
    void load();
  }, [load]);

  const retry = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await retryAdminGatewayDeadLetters();
      notify(
        `Posto de novo em fila: ${String(result.pushes)} envios, ${String(result.pulls)} recolhas, ${String(result.conversions)} conversões.`,
        "success",
      );
      await load();
    } catch (failure) {
      notify(
        failure instanceof AdminApiError && failure.code === "ACCESS_DENIED"
          ? "Não tem permissão para repetir a sincronização."
          : "Não foi possível tentar de novo. Tente mais tarde.",
        "danger",
      );
    } finally {
      setBusy(false);
    }
  };

  const nearLimit =
    status !== null &&
    status.pendingUploads > 0 &&
    status.oldestUploadAgeSeconds !== null &&
    status.oldestUploadAgeSeconds >= UPLOAD_WARNING_SECONDS;

  return (
    <Card title="Sincronização com o site" aria-busy={state === "loading"}>
      {state === "loading" ? <StateMessage role="status">A carregar…</StateMessage> : null}
      {state === "denied" ? (
        <StateMessage>Sem permissão para ver o estado da sincronização.</StateMessage>
      ) : null}
      {state === "error" ? (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={() => void load()}>Tentar novamente</Button>}
        >
          Não foi possível carregar o estado da sincronização.
        </StateMessage>
      ) : null}
      {state === "ready" && status !== null ? (
        <>
          <dl className="ns-facts">
            <div>
              <dt>Estado</dt>
              <dd>
                <StatusPill tone={status.enabled ? "success" : "neutral"}>
                  {status.enabled ? "Ativa" : "Desativada"}
                </StatusPill>
              </dd>
            </div>
            <div>
              <dt>Última recolha</dt>
              <dd>
                {status.lastSuccessAt === null
                  ? "Ainda nenhuma"
                  : formatDateTimeMedium(status.lastSuccessAt)}
              </dd>
            </div>
            <div>
              <dt>Pendentes</dt>
              <dd>{status.pendingPush}</dd>
            </div>
            <div>
              <dt>Com erro</dt>
              <dd>{status.deadLetters}</dd>
            </div>
          </dl>
          {status.lastError === undefined ? null : (
            <StateMessage tone="error" role="alert">
              {errorLabel[status.lastError]}
              {status.lastErrorDetail !== undefined &&
              detailLabel[status.lastErrorDetail] !== undefined
                ? ` ${detailLabel[status.lastErrorDetail]}`
                : ""}
            </StateMessage>
          )}
          {nearLimit ? (
            <StateMessage tone="error" role="alert">
              {`Há ${String(status.pendingUploads)} carregamentos de clientes à espera no site há mais de 25 dias. O site apaga-os aos 30 dias.`}
            </StateMessage>
          ) : null}
          {status.deadLetters > 0 && canRetry !== false ? (
            <div className="admin-form__actions">
              <Button variant="secondary" loading={busy} onClick={() => void retry()}>
                Tentar de novo
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </Card>
  );
}
