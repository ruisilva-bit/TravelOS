import { Button, Card, Dialog, StateMessage, TextField, useToast } from "@travelos/design-system";
import { useCallback, useEffect, useState } from "react";

import {
  AdminApiError,
  archiveAdminLostReason,
  listAdminLostReasons,
  saveAdminLostReason,
} from "../api.js";

type Reason = Awaited<ReturnType<typeof listAdminLostReasons>>["reasons"][number];
type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly reasons: readonly Reason[] };

const failureMessage = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.reason === "STALE" || error.status === 409) {
      return "Este motivo foi alterado por outra pessoa. A lista foi atualizada.";
    }
    if (error.code === "ACCESS_DENIED") return "Não tem permissão para alterar os motivos.";
  }
  return "Não foi possível guardar. Tente novamente.";
};

/** The reasons offered when a request is marked as lost: list, add, rename, archive. Needs a ToastProvider. */
export function LostReasonsCard({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [newLabel, setNewLabel] = useState("");
  const [renaming, setRenaming] = useState<Reason | null>(null);
  const [renameLabel, setRenameLabel] = useState("");
  const [archiving, setArchiving] = useState<Reason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    try {
      const { reasons } = await listAdminLostReasons();
      setState({
        kind: "ready",
        reasons: [...reasons].sort((a, b) => a.position - b.position),
      });
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      } else if (failure instanceof AdminApiError && failure.code === "ACCESS_DENIED") {
        setState({ kind: "denied" });
      } else {
        setState({ kind: "error" });
      }
    }
  }, [onAuthenticationRequired]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs a write; shows a refusal in plain Portuguese and always reloads the list. */
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      } else {
        setError(failureMessage(failure));
      }
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  };

  if (state.kind === "loading") {
    return <StateMessage role="status">A carregar motivos de perda…</StateMessage>;
  }
  if (state.kind === "denied") {
    return <StateMessage>Sem permissão para ver os motivos de perda.</StateMessage>;
  }
  if (state.kind === "error") {
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={<Button onClick={() => void reload()}>Tentar novamente</Button>}
      >
        Não foi possível carregar os motivos de perda.
      </StateMessage>
    );
  }

  const active = state.reasons.filter((reason) => !reason.archived);
  const archived = state.reasons.filter((reason) => reason.archived);
  const maxPosition = state.reasons.reduce((max, reason) => Math.max(max, reason.position), 0);

  const add = (): Promise<boolean> =>
    run(async () => {
      await saveAdminLostReason({
        reasonId: null,
        expectedLockVersion: null,
        label: newLabel.trim(),
        position: maxPosition + 1,
      });
      setNewLabel("");
      notify("Motivo adicionado.", "success");
    });

  return (
    <Card title="Motivos de perda" className="ps-card">
      <p className="ps-hint">São as opções que aparecem quando um pedido é marcado como perdido.</p>
      {error === null || renaming !== null || archiving !== null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      {active.length === 0 ? (
        <p className="ps-hint">Ainda não há motivos.</p>
      ) : (
        <ul className="ps-list">
          {active.map((reason) => (
            <li key={reason.id} className="ps-row ps-row--reason">
              <span className="ps-row__name">{reason.label}</span>
              <span className="ps-row__actions">
                <Button
                  aria-label={`Renomear ${reason.label}`}
                  onClick={() => {
                    setError(null);
                    setRenameLabel(reason.label);
                    setRenaming(reason);
                  }}
                >
                  Renomear
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Arquivar motivo ${reason.label}`}
                  onClick={() => {
                    setError(null);
                    setArchiving(reason);
                  }}
                >
                  Arquivar
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {archived.length === 0 ? null : (
        <p className="ps-archived">
          Arquivados: {archived.map((reason) => reason.label).join(", ")}
        </p>
      )}
      <form
        className="ps-add"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <TextField
          label="Novo motivo de perda"
          maxLength={80}
          value={newLabel}
          onChange={(event) => setNewLabel(event.target.value)}
        />
        <Button variant="primary" type="submit" loading={busy} disabled={newLabel.trim() === ""}>
          Adicionar motivo
        </Button>
      </form>
      {renaming === null ? null : (
        <Dialog
          open
          title="Renomear motivo"
          confirmLabel="Guardar"
          busy={busy}
          onClose={() => setRenaming(null)}
          onConfirm={() => {
            if (renameLabel.trim() === "") {
              setError("Indique o nome do motivo.");
              return;
            }
            void run(async () => {
              await saveAdminLostReason({
                reasonId: renaming.id,
                expectedLockVersion: renaming.lockVersion,
                label: renameLabel.trim(),
                position: renaming.position,
              });
              notify("Motivo guardado.", "success");
              setRenaming(null);
            });
          }}
        >
          <TextField
            label="Nome do motivo"
            maxLength={80}
            value={renameLabel}
            onChange={(event) => setRenameLabel(event.target.value)}
          />
          {error === null ? null : (
            <StateMessage tone="error" role="alert">
              {error}
            </StateMessage>
          )}
        </Dialog>
      )}
      {archiving === null ? null : (
        <Dialog
          open
          title="Arquivar motivo"
          description={`O motivo «${archiving.label}» deixa de aparecer ao marcar um pedido como perdido. Os pedidos já perdidos com este motivo não mudam.`}
          confirmLabel="Arquivar motivo"
          tone="danger"
          busy={busy}
          onClose={() => setArchiving(null)}
          onConfirm={() =>
            void run(async () => {
              await archiveAdminLostReason(archiving.id);
              notify("Motivo arquivado.", "success");
              setArchiving(null);
            })
          }
        >
          {error === null ? null : (
            <StateMessage tone="error" role="alert">
              {error}
            </StateMessage>
          )}
        </Dialog>
      )}
    </Card>
  );
}
