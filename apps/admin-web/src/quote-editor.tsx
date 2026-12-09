import {
  Button,
  ButtonLink,
  Dialog,
  EmptyState,
  MenuButton,
  PageHeader,
  StateMessage,
  StatusPill,
  Tabs,
  ToastProvider,
  useToast,
} from "@travelos/design-system";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  AdminApiError,
  addAdminCatalogImagesToQuoteLine,
  applyAdminQuoteMargin,
  archiveAdminQuote,
  convertAdminQuoteToTrip,
  declineAdminQuote,
  reviseAdminQuote,
  revokeAdminQuoteShareLink,
  saveAdminQuoteLineToCatalog,
} from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";
import { catalogImagesNotices } from "./catalog/catalog-images-notice.js";
import { DraftTextArea } from "./quote-fields.js";
import { STATE_LABELS, daysBetween } from "./quote-format.js";
import { ProposalEditor } from "./proposal-editor.js";
import { QuoteStateBanner } from "./quote-banners.js";
import { QuoteDuplicateDialog, QuoteTemplateDialog } from "./quote-reuse-dialogs.js";
import { QuoteShiftDialog } from "./quote-shift-dialog.js";
import { QuoteGallery } from "./quote-gallery.js";
import { QuotePlaceDialogs, photoQueryOf, useQuotePlaceTools } from "./quote-place-tools.js";
import { QuoteGrid } from "./quote-grid.js";
import type { FocusRequest } from "./quote-grid.js";
import { QuoteSendDialog } from "./quote-send-dialog.js";
import { QuoteStrip } from "./quote-strip.js";
import { QuoteSummary } from "./quote-summary.js";
import { QuoteVersions } from "./quote-versions.js";
import { useQuoteActions } from "./use-quote-actions.js";
import { useQuoteImages } from "./use-quote-images.js";
import { QUOTE_CONFLICT_MESSAGE, useQuoteEditor } from "./use-quote-editor.js";

type Confirm = "decline" | "archive" | null;
type Reuse = "duplicate" | "template" | null;

function QuoteEditorBody({
  quoteId,
  onAuthenticationRequired,
}: {
  readonly quoteId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  const editor = useQuoteEditor(quoteId, onAuthenticationRequired);
  const { detail, run, load, saving } = editor;
  const { notify } = useToast();
  const gallery = useQuoteImages(quoteId, onAuthenticationRequired);
  const reloadGallery = gallery.reload;
  const onCatalogImages = useCallback(
    (added: number, skipped: number): void => {
      void reloadGallery();
      for (const notice of catalogImagesNotices(added, skipped)) notify(notice.text, notice.tone);
    },
    [reloadGallery, notify],
  );
  const actions = useQuoteActions(editor, quoteId, onCatalogImages);
  const places = useQuotePlaceTools();
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [reuse, setReuse] = useState<Reuse>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [shiftPrompt, setShiftPrompt] = useState<{ next: string; days: number } | null>(null);
  const [savedOnce, setSavedOnce] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const wasSaving = useRef(false);

  useEffect(() => {
    if (wasSaving.current && !saving && editor.error === null && !editor.conflict)
      setSavedOnce(true);
    wasSaving.current = saving;
  }, [saving, editor.error, editor.conflict]);

  if (load.kind === "loading")
    return <StateMessage role="status">A carregar o orçamento…</StateMessage>;
  if (load.kind === "denied") {
    return (
      <EmptyState
        tone="error"
        headingLevel={1}
        title="Acesso não autorizado"
        description="Não tem permissão para consultar este orçamento."
      />
    );
  }
  if (load.kind === "not-found") {
    return (
      <EmptyState
        headingLevel={1}
        title="Orçamento não encontrado"
        description="Este orçamento não está disponível nesta agência."
        action={<ButtonLink href="#/orcamentos">Ver orçamentos</ButtonLink>}
      />
    );
  }
  if (load.kind === "error" || detail === null) {
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={<Button onClick={() => void editor.reload()}>Tentar novamente</Button>}
      >
        {load.kind === "error" ? load.message : "Não foi possível carregar o orçamento."}
      </StateMessage>
    );
  }

  const { quote } = detail;
  const editable = quote.state === "DRAFT";
  const [stateLabel, stateTone] = STATE_LABELS[quote.state];
  const id = quote.id;

  const { patchHeader, patchLine, addLine, addLines, addFromCatalog, duplicate, remove, reorder } =
    actions;
  const saveToCatalog = (line: { id: string }): void => {
    saveAdminQuoteLineToCatalog(id, line.id).then(
      () => notify("Guardado no catálogo.", "success"),
      (failure: unknown) => {
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        else notify(crmErrorMessage(failure), "danger");
      },
    );
  };
  /** A catalog item was picked into an existing line: its pictures follow into the proposal. */
  const catalogPicked = (line: { id: string }, item: { id: string; imageCount: number }): void => {
    if (item.imageCount === 0) return;
    addAdminCatalogImagesToQuoteLine(id, line.id, item.id).then(
      (copied) => onCatalogImages(copied.imagesAdded, copied.imagesSkipped),
      (failure: unknown) => {
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        else notify("Não foi possível copiar as imagens do catálogo.", "danger");
      },
    );
  };
  const focusCell = (lineId: string, col: string): void =>
    setFocusRequest({ lineId, col, nonce: Date.now() });

  /** A new start date: offer to move the service dates by the same number of days. */
  const changeStartDate = (next: string | null): void => {
    const hasDates = detail.lines.some((line) => line.startDate !== null || line.endDate !== null);
    if (quote.startDate !== null && next !== null && next !== quote.startDate && hasDates) {
      setShiftPrompt({ next, days: daysBetween(quote.startDate, next) });
      return;
    }
    patchHeader({ startDate: next });
  };

  const attempt = async (work: () => Promise<unknown>): Promise<boolean> => {
    setActionError(null);
    try {
      await work();
      return true;
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      else if (failure instanceof AdminApiError && failure.code === "CONFLICT")
        setActionError(QUOTE_CONFLICT_MESSAGE);
      else setActionError(crmErrorMessage(failure));
      return false;
    }
  };

  const transition = (kind: "decline" | "archive"): void => {
    const work = kind === "decline" ? declineAdminQuote : archiveAdminQuote;
    void run((current) => work(id, { expectedLockVersion: current.quote.lockVersion }));
  };

  const revise = (): void => {
    void run((current) => reviseAdminQuote(id, { expectedLockVersion: current.quote.lockVersion }));
  };

  const more = [
    { key: "duplicate", label: "Duplicar orçamento", onSelect: () => setReuse("duplicate") },
    { key: "template", label: "Guardar como modelo", onSelect: () => setReuse("template") },
    ...(quote.state === "SENT"
      ? [{ key: "decline", label: "Marcar como recusado", onSelect: () => setConfirm("decline") }]
      : []),
    ...(quote.state !== "ARCHIVED" && quote.state !== "ACCEPTED"
      ? [{ key: "archive", label: "Arquivar", onSelect: () => setConfirm("archive") }]
      : []),
  ];

  return (
    <>
      <PageHeader
        back={{ href: "#/orcamentos", label: "← Voltar aos orçamentos" }}
        title={`Orçamento ${quote.number}`}
        status={<StatusPill tone={stateTone}>{stateLabel}</StatusPill>}
        actions={
          <>
            <ButtonLink
              href={`/api/admin/quotes/${encodeURIComponent(id)}/preview`}
              target="_blank"
              rel="noopener noreferrer"
            >
              Pré-visualizar proposta
            </ButtonLink>
            {quote.state === "DRAFT" ? (
              <Button variant="primary" onClick={() => setSending(true)}>
                Enviar ao cliente
              </Button>
            ) : null}
            {quote.state === "SENT" ? (
              <Button variant="primary" onClick={revise}>
                Editar (nova versão)
              </Button>
            ) : null}
            {more.length > 0 ? <MenuButton label="Mais ações do orçamento" items={more} /> : null}
          </>
        }
      />
      {editor.conflict ? (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={() => void editor.reload()}>Recarregar orçamento</Button>}
        >
          {QUOTE_CONFLICT_MESSAGE}
        </StateMessage>
      ) : null}
      {editor.error === null ? null : (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={() => editor.setError(null)}>Fechar</Button>}
        >
          {editor.error}
        </StateMessage>
      )}
      {actionError === null ? null : (
        <StateMessage tone="error" role="alert">
          {actionError}
        </StateMessage>
      )}
      <QuoteStateBanner
        detail={detail}
        stateLabel={stateLabel}
        onConvert={() =>
          void attempt(async () => {
            const converted = await convertAdminQuoteToTrip(id);
            window.location.hash = `#/viagens/${encodeURIComponent(converted.tripId)}`;
          })
        }
      />
      <QuoteStrip
        detail={detail}
        editable={editable}
        saveStatus={saving ? "A guardar…" : savedOnce ? "Guardado." : ""}
        onPatchHeader={patchHeader}
        onStartDate={changeStartDate}
      />
      <QuoteGallery
        quoteId={id}
        detail={detail}
        gallery={gallery}
        onFindPhotos={() => places.findPhotos(photoQueryOf(detail))}
      />
      <Tabs
        label="Áreas do orçamento"
        tabs={[
          {
            id: "orcamento",
            label: "Orçamento",
            panel: (
              <div className="q-layout">
                <div className="q-main">
                  <QuoteGrid
                    detail={detail}
                    editable={editable}
                    focusRequest={focusRequest}
                    onPatchLine={patchLine}
                    onCatalogPicked={catalogPicked}
                    onAddLine={(section, service, category) =>
                      addLine({ section, service, category })
                    }
                    onPasteLines={addLines}
                    onCreateFromCatalog={(section, item) => addFromCatalog(section, item.id)}
                    onSaveToCatalog={saveToCatalog}
                    onSearchHotel={places.searchHotel}
                    onDuplicate={duplicate}
                    onDelete={remove}
                    onReorder={reorder}
                    onFocusCell={focusCell}
                  />
                  <section className="q-notes" aria-label="Notas internas">
                    <DraftTextArea
                      label="Notas internas"
                      hint="Visível apenas à agência."
                      value={quote.internalNotes ?? ""}
                      disabled={!editable}
                      maxLength={8000}
                      onCommit={(value) =>
                        patchHeader({ internalNotes: value.trim() === "" ? null : value.trim() })
                      }
                    />
                  </section>
                  <QuoteVersions
                    versions={detail.versions}
                    onRevoke={async (link) => {
                      if (await attempt(() => revokeAdminQuoteShareLink(link.shareLinkId)))
                        await editor.reload();
                    }}
                  />
                </div>
                <QuoteSummary
                  detail={detail}
                  editable={editable}
                  onPatchHeader={patchHeader}
                  onApplyMargin={(rounding) =>
                    void run(() => applyAdminQuoteMargin(id, { lineIds: null, rounding }))
                  }
                  onRounding={actions.setRounding}
                  onFocusLine={(lineId) => focusCell(lineId, "service")}
                />
              </div>
            ),
          },
          {
            id: "proposta",
            label: "Proposta ao cliente",
            panel: (
              <ProposalEditor
                detail={detail}
                editable={editable}
                run={run}
                gallery={gallery}
                onPatchHeader={patchHeader}
                onPatchLine={patchLine}
                onRevise={revise}
              />
            ),
          },
        ]}
      />
      <QuotePlaceDialogs
        tools={places}
        detail={detail}
        gallery={gallery}
        onPatchLine={patchLine}
        onAuthenticationRequired={onAuthenticationRequired}
      />
      {reuse === "duplicate" ? (
        <QuoteDuplicateDialog
          quoteId={id}
          onClose={() => setReuse(null)}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      ) : null}
      {reuse === "template" ? (
        <QuoteTemplateDialog
          quoteId={id}
          title={quote.title}
          onClose={() => setReuse(null)}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      ) : null}
      {sending ? (
        <QuoteSendDialog
          detail={detail}
          onSent={() => void editor.reload()}
          onClose={() => setSending(false)}
          onAuthenticationRequired={onAuthenticationRequired}
        />
      ) : null}
      <QuoteShiftDialog
        prompt={shiftPrompt}
        startDate={quote.startDate}
        onClose={() => setShiftPrompt(null)}
        onShift={(days) => actions.shiftDates(days)}
        onOnlyStart={(next) => patchHeader({ startDate: next })}
      />
      <Dialog
        open={confirm !== null}
        tone="danger"
        title={confirm === "decline" ? "Marcar como recusado?" : "Arquivar orçamento?"}
        description={
          confirm === "decline"
            ? "O orçamento passa a recusado e os links enviados deixam de aceitar a proposta."
            : "O orçamento sai da lista ativa. Esta ação não se pode desfazer aqui."
        }
        confirmLabel={confirm === "decline" ? "Marcar como recusado" : "Arquivar"}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          const kind = confirm;
          setConfirm(null);
          if (kind !== null) transition(kind);
        }}
      />
    </>
  );
}

/** `#/orcamentos/:id` */
export function QuoteEditor({
  quoteId,
  onAuthenticationRequired,
}: {
  readonly quoteId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  return (
    <ToastProvider>
      <QuoteEditorBody
        key={quoteId}
        quoteId={quoteId}
        onAuthenticationRequired={onAuthenticationRequired}
      />
    </ToastProvider>
  );
}
