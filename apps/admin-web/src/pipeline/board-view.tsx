import {
  Button,
  EmptyState,
  PageHeader,
  Select,
  StateMessage,
  TextField,
  ToastProvider,
  useToast,
} from "@travelos/design-system";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";

import { AdminApiError, getAdminPipelineBoard, moveAdminLead } from "../api.js";
import { BoardColumn } from "./board-column.js";
import { LostDialog } from "./lost-dialog.js";
import { STALE_BOARD_MESSAGE, TAG_LABELS, TAG_ORDER } from "./pipeline-labels.js";
import type { BoardCard, BoardStage } from "./pipeline-labels.js";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly stages: readonly BoardStage[] };

const SEARCH_DELAY_MS = 250;

const withCardIn = (
  stages: readonly BoardStage[],
  leadId: string,
  toStageId: string,
): readonly BoardStage[] => {
  const moving = stages.flatMap((stage) => stage.cards).find((card) => card.leadId === leadId);
  if (moving === undefined) return stages;
  return stages.map((stage) => ({
    ...stage,
    cards:
      stage.id === toStageId
        ? [...stage.cards.filter((card) => card.leadId !== leadId), moving]
        : stage.cards.filter((card) => card.leadId !== leadId),
  }));
};

function Board({ onAuthenticationRequired }: { readonly onAuthenticationRequired: () => void }) {
  const { notify } = useToast();
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [dragging, setDragging] = useState<string | null>(null);
  const [lostCard, setLostCard] = useState<BoardCard | null>(null);
  const [mobileStageId, setMobileStageId] = useState<string | null>(null);
  const filters = useRef({ query, tag });
  filters.current = { query, tag };
  const latestLoad = useRef(0);
  // The card to give keyboard focus back to after a keyboard move. It is state, not a ref, so that only the
  // render that also holds the moved card acts on it: an effect left over from the render before the move
  // sees the old value and does nothing (a ref would be used up by that stale effect, and the focus lost when
  // the card remounts in its new column).
  const [focusLeadId, setFocusLeadId] = useState<string | null>(null);

  // A moved card remounts in its new column; give keyboard users their focus back.
  useEffect(() => {
    if (focusLeadId === null) return;
    const element = document.querySelector<HTMLElement>(`[data-lead-id="${focusLeadId}"]`);
    if (element !== null) element.focus();
    setFocusLeadId(null);
  }, [state, focusLeadId]);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (): Promise<void> => {
    const ticket = ++latestLoad.current;
    const { query: q, tag: t } = filters.current;
    try {
      const board = await getAdminPipelineBoard({
        ...(q === "" ? {} : { q }),
        ...(t === "" ? {} : { tag: t }),
      });
      if (ticket === latestLoad.current) {
        setState({
          kind: "ready",
          stages: [...board.stages]
            .filter((stage) => !stage.archived || stage.cards.length > 0)
            .sort((left, right) => left.position - right.position),
        });
      }
    } catch (error) {
      if (ticket !== latestLoad.current) return;
      if (error instanceof AdminApiError && error.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      } else if (error instanceof AdminApiError && error.code === "ACCESS_DENIED") {
        setState({ kind: "denied" });
      } else {
        setState({ kind: "error" });
      }
    }
  }, [onAuthenticationRequired]);

  useEffect(() => {
    void load();
  }, [load, query, tag]);

  const stages = state.kind === "ready" ? state.stages : [];
  const activeMobileId = mobileStageId ?? stages[0]?.id ?? null;

  const staleAndReload = useCallback((): void => {
    notify(STALE_BOARD_MESSAGE, "danger");
    void load();
  }, [load, notify]);

  const move = useCallback(
    async (leadId: string, toStageId: string, refocus = false): Promise<void> => {
      if (state.kind !== "ready") return;
      const from = state.stages.find((stage) => stage.cards.some((card) => card.leadId === leadId));
      const card = from?.cards.find((item) => item.leadId === leadId);
      const target = state.stages.find((stage) => stage.id === toStageId);
      if (from === undefined || card === undefined || target === undefined) return;
      if (from.id === toStageId) return;
      if (target.type === "PERDIDO") {
        setLostCard(card);
        return;
      }
      const before = state.stages;
      if (refocus) setFocusLeadId(leadId);
      setState({ kind: "ready", stages: withCardIn(before, leadId, toStageId) });
      try {
        await moveAdminLead(leadId, { toStageId, expectedLockVersion: card.lockVersion });
        void load();
      } catch (error) {
        setState({ kind: "ready", stages: before });
        if (error instanceof AdminApiError && error.code === "AUTHENTICATION_REQUIRED") {
          onAuthenticationRequired();
        } else if (
          error instanceof AdminApiError &&
          (error.reason === "STALE" || error.status === 409)
        ) {
          staleAndReload();
        } else {
          notify("Não foi possível mover o pedido. Tente novamente.", "danger");
          void load();
        }
      }
    },
    [load, notify, onAuthenticationRequired, staleAndReload, state],
  );

  const onDragStart = (leadId: string, event: DragEvent<HTMLElement>): void => {
    setDragging(leadId);
    event.dataTransfer.setData("text/plain", leadId);
    event.dataTransfer.effectAllowed = "move";
  };

  const total = stages.reduce((sum, stage) => sum + stage.cards.length, 0);

  return (
    <>
      <PageHeader
        title="Pedidos"
        description="Arraste cada pedido para a etapa seguinte. Com o teclado, use Alt + setas."
      />
      <div className="pb-filters">
        <TextField
          label="Pesquisar"
          type="search"
          placeholder="Cliente ou destino"
          className="pb-filters__search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select label="Etiqueta" value={tag} onChange={(event) => setTag(event.target.value)}>
          <option value="">Todas</option>
          {TAG_ORDER.map((value) => (
            <option key={value} value={value}>
              {TAG_LABELS[value]}
            </option>
          ))}
        </Select>
        <Select
          label="Etapa"
          className="pb-filters__stage"
          value={activeMobileId ?? ""}
          onChange={(event) => setMobileStageId(event.target.value)}
        >
          {stages.map((stage) => (
            <option key={stage.id} value={stage.id}>
              {`${stage.name} (${String(stage.cards.length)})`}
            </option>
          ))}
        </Select>
        <a className="ds-button ds-button--ghost pb-filters__settings" href="#/definicoes/etapas">
          Definições das etapas
        </a>
      </div>
      {state.kind === "denied" ? (
        <EmptyState
          tone="error"
          headingLevel={2}
          title="Acesso não autorizado"
          description="Não tem permissão para consultar os pedidos desta agência."
        />
      ) : state.kind === "error" ? (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={() => void load()}>Tentar novamente</Button>}
        >
          Não foi possível carregar o quadro de pedidos.
        </StateMessage>
      ) : state.kind === "loading" ? (
        <StateMessage role="status">A carregar pedidos…</StateMessage>
      ) : (
        <>
          {total === 0 && (query !== "" || tag !== "") ? (
            <StateMessage>Nenhum pedido corresponde a estes filtros.</StateMessage>
          ) : null}
          <div className="pb-board">
            {stages.map((stage) => (
              <BoardColumn
                key={stage.id}
                stage={stage}
                stages={stages}
                draggingLeadId={dragging}
                mobileActive={stage.id === activeMobileId}
                onDragStart={onDragStart}
                onDragEnd={() => setDragging(null)}
                onDropCard={(toStageId) => {
                  const leadId = dragging;
                  setDragging(null);
                  if (leadId !== null) void move(leadId, toStageId);
                }}
                onMove={(leadId, toStageId, refocus) => void move(leadId, toStageId, refocus)}
              />
            ))}
          </div>
        </>
      )}
      {lostCard === null ? null : (
        <LostDialog
          card={lostCard}
          onClose={() => setLostCard(null)}
          onDone={() => {
            setLostCard(null);
            notify("Pedido marcado como perdido.", "success");
            void load();
          }}
          onStale={() => {
            setLostCard(null);
            staleAndReload();
          }}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      )}
    </>
  );
}

export function PipelineBoardView({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  return (
    <ToastProvider>
      <Board onAuthenticationRequired={onAuthenticationRequired} />
    </ToastProvider>
  );
}
