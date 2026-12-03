import {
  Button,
  Card,
  Dialog,
  EmptyState,
  PageHeader,
  Select,
  StateMessage,
  TextField,
  ToastProvider,
  useToast,
} from "@travelos/design-system";
import type { AdminPipelineEvent, AdminPipelineStageType } from "@travelos/contracts/admin";
import { useCallback, useEffect, useState } from "react";

import {
  AdminApiError,
  archiveAdminPipelineStage,
  listAdminPipelineAutomations,
  listAdminPipelineStages,
  saveAdminPipelineStage,
} from "../api.js";
import { AutomationTable } from "./automation-table.js";
import { LostReasonsCard } from "./lost-reasons-card.js";
import { StageEditDialog } from "./stage-edit-dialog.js";
import { STAGE_IN_USE_MESSAGE, STAGE_TYPE_LABELS, STAGE_TYPES } from "./pipeline-labels.js";

type Stage = Awaited<ReturnType<typeof listAdminPipelineStages>>["stages"][number];
type Loaded = {
  readonly stages: readonly Stage[];
  readonly targets: ReadonlyMap<AdminPipelineEvent, string | null>;
};
type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "error" }
  | ({ readonly kind: "ready" } & Loaded);

const DEFAULT_COLOR = "#1b6c80";
const MAX_POSITION = 1000;
const REORDER_INCOMPLETE_MESSAGE = "A ordem ficou incompleta. Tente de novo.";

const failureMessage = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.reason === "IN_USE" || error.reason === "AUTOMATION_TARGET") {
      return STAGE_IN_USE_MESSAGE;
    }
    if (error.reason === "LAST_OF_TYPE") {
      return "Tem de existir pelo menos uma etapa deste tipo.";
    }
    if (error.reason === "STALE" || error.status === 409) {
      return "Esta etapa foi alterada por outra pessoa. A lista foi atualizada.";
    }
    if (error.code === "ACCESS_DENIED") return "Não tem permissão para alterar as etapas.";
  }
  return "Não foi possível guardar. Tente novamente.";
};

function Settings({ onAuthenticationRequired }: { readonly onAuthenticationRequired: () => void }) {
  const { notify } = useToast();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<AdminPipelineStageType>("EM_TRABALHO");
  const [newColor, setNewColor] = useState(DEFAULT_COLOR);
  const [editing, setEditing] = useState<Stage | null>(null);
  const [archiving, setArchiving] = useState<Stage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchAll = useCallback(async (): Promise<Loaded> => {
    const [stages, automations] = await Promise.all([
      listAdminPipelineStages(),
      listAdminPipelineAutomations(),
    ]);
    return {
      stages: [...stages.stages].sort((a, b) => a.position - b.position),
      targets: new Map(automations.automations.map((item) => [item.event, item.stageId])),
    };
  }, []);

  const reload = useCallback(async (): Promise<Loaded | null> => {
    try {
      const loaded = await fetchAll();
      setState({ kind: "ready", ...loaded });
      return loaded;
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      } else if (failure instanceof AdminApiError && failure.code === "ACCESS_DENIED") {
        setState({ kind: "denied" });
      } else {
        setState({ kind: "error" });
      }
      return null;
    }
  }, [fetchAll, onAuthenticationRequired]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Runs a write; shows the server's refusal in plain Portuguese and always reloads the list. */
  const run = async (action: () => Promise<void>, onError?: (message: string) => void) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      return true;
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      } else {
        (onError ?? setError)(failureMessage(failure));
      }
      return false;
    } finally {
      await reload();
      setBusy(false);
    }
  };

  if (state.kind === "loading")
    return <StateMessage role="status">A carregar etapas…</StateMessage>;
  if (state.kind === "denied") {
    return (
      <EmptyState
        tone="error"
        headingLevel={2}
        title="Acesso não autorizado"
        description="Não tem permissão para consultar as etapas dos pedidos."
      />
    );
  }
  if (state.kind === "error") {
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={<Button onClick={() => void reload()}>Tentar novamente</Button>}
      >
        Não foi possível carregar as etapas.
      </StateMessage>
    );
  }

  const { stages, targets } = state;
  const active = stages.filter((stage) => !stage.archived);
  const archived = stages.filter((stage) => stage.archived);
  const maxPosition = stages.reduce((max, stage) => Math.max(max, stage.position), 0);

  const toRequest = (stage: Stage, patch: Partial<Stage> = {}) => ({
    stageId: stage.id,
    expectedLockVersion: stage.lockVersion,
    name: patch.name ?? stage.name,
    color: patch.color ?? stage.color,
    position: patch.position ?? stage.position,
    type: patch.type ?? stage.type,
  });

  const add = (): Promise<boolean> =>
    run(async () => {
      await saveAdminPipelineStage({
        stageId: null,
        expectedLockVersion: null,
        name: newName.trim(),
        color: newColor,
        position: maxPosition + 1,
        type: newType,
      });
      setNewName("");
      notify("Etapa adicionada.", "success");
    });

  /**
   * Swaps two neighbours. Positions are unique and each save is its own request, so the first stage is
   * parked on a free position, the neighbour takes its place, and then the first lands on the neighbour's.
   */
  const reorder = (stage: Stage, direction: -1 | 1): Promise<boolean> => {
    const index = active.findIndex((item) => item.id === stage.id);
    const neighbour = active[index + direction];
    if (neighbour === undefined) return Promise.resolve(false);
    if (maxPosition + 1 > MAX_POSITION) {
      setError(REORDER_INCOMPLETE_MESSAGE);
      return Promise.resolve(false);
    }
    let started = false;
    return run(
      async () => {
        await saveAdminPipelineStage(toRequest(stage, { position: maxPosition + 1 }));
        started = true;
        const fresh = await fetchAll();
        const other = fresh.stages.find((item) => item.id === neighbour.id) ?? neighbour;
        await saveAdminPipelineStage(toRequest(other, { position: stage.position }));
        const latest = (await fetchAll()).stages.find((item) => item.id === stage.id) ?? stage;
        await saveAdminPipelineStage(toRequest(latest, { position: neighbour.position }));
      },
      // Once the first save went through, a failure leaves the order half changed.
      (message) => setError(started ? REORDER_INCOMPLETE_MESSAGE : message),
    );
  };

  return (
    <>
      {error === null || editing !== null || archiving !== null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <Card title="Etapas" className="ps-card">
        <ol className="ps-list">
          {active.map((stage, index) => (
            <li key={stage.id} className="ps-row">
              <span
                className="ps-row__swatch"
                style={{ background: stage.color }}
                aria-hidden="true"
              />
              <span className="ps-row__name">{stage.name}</span>
              <span className="ps-row__type">{STAGE_TYPE_LABELS[stage.type]}</span>
              <span className="ps-row__actions">
                <Button
                  variant="ghost"
                  aria-label={`Subir ${stage.name}`}
                  disabled={busy || index === 0}
                  onClick={() => void reorder(stage, -1)}
                >
                  ↑
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Descer ${stage.name}`}
                  disabled={busy || index === active.length - 1}
                  onClick={() => void reorder(stage, 1)}
                >
                  ↓
                </Button>
                <Button aria-label={`Editar ${stage.name}`} onClick={() => setEditing(stage)}>
                  Editar
                </Button>
                <Button
                  variant="ghost"
                  aria-label={`Arquivar ${stage.name}`}
                  onClick={() => {
                    setError(null);
                    setArchiving(stage);
                  }}
                >
                  Arquivar
                </Button>
              </span>
            </li>
          ))}
        </ol>
        {archived.length === 0 ? null : (
          <p className="ps-archived">
            Arquivadas: {archived.map((stage) => stage.name).join(", ")}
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
            label="Nome da nova etapa"
            maxLength={60}
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
          />
          <Select
            label="Tipo da nova etapa"
            value={newType}
            onChange={(event) => setNewType(event.target.value as AdminPipelineStageType)}
          >
            {STAGE_TYPES.map((type) => (
              <option key={type} value={type}>
                {STAGE_TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
          <TextField
            label="Cor da nova etapa"
            type="color"
            value={newColor}
            onChange={(event) => setNewColor(event.target.value)}
          />
          <Button variant="primary" type="submit" loading={busy} disabled={newName.trim() === ""}>
            Adicionar etapa
          </Button>
        </form>
      </Card>
      <Card title="Automatismos" className="ps-card">
        <p className="ps-hint">
          Escolha para que etapa o pedido passa quando acontece cada situação. «Não mover» deixa-o
          onde está.
        </p>
        <div className="ps-auto">
          <AutomationTable
            stages={stages}
            targets={targets}
            onAuthenticationRequired={onAuthenticationRequired}
          />
        </div>
      </Card>
      <LostReasonsCard onAuthenticationRequired={onAuthenticationRequired} />
      {editing === null ? null : (
        <StageEditDialog
          key={editing.id}
          stage={editing}
          busy={busy}
          error={error}
          onClose={() => setEditing(null)}
          onSave={(patch) =>
            run(
              async () => {
                await saveAdminPipelineStage(toRequest(editing, patch));
                notify("Etapa guardada.", "success");
                setEditing(null);
              },
              (message) => setError(message),
            )
          }
        />
      )}
      {archiving === null ? null : (
        <Dialog
          open
          title="Arquivar etapa"
          description={`A etapa «${archiving.name}» deixa de aparecer no quadro. Só é possível se não tiver pedidos nem automatismos.`}
          confirmLabel="Arquivar etapa"
          tone="danger"
          busy={busy}
          onClose={() => setArchiving(null)}
          onConfirm={() =>
            void run(
              async () => {
                await archiveAdminPipelineStage(archiving.id);
                notify("Etapa arquivada.", "success");
                setArchiving(null);
              },
              (message) => setError(message),
            )
          }
        >
          {error === null ? null : (
            <StateMessage tone="error" role="alert">
              {error}
            </StateMessage>
          )}
        </Dialog>
      )}
    </>
  );
}

export function StageSettingsView({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  return (
    <ToastProvider>
      <PageHeader
        back={{ href: "#/pedidos", label: "← Voltar aos pedidos" }}
        title="Etapas dos pedidos"
        description="Escolha as colunas do quadro, a ordem e as cores."
      />
      <Settings onAuthenticationRequired={onAuthenticationRequired} />
    </ToastProvider>
  );
}
