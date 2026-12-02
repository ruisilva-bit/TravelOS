import {
  Button,
  Card,
  Dialog,
  EmptyState,
  PageHeader,
  Select,
  StateMessage,
  TextArea,
  TextField,
  useToast,
} from "@travelos/design-system";
import { FORM_FIELD_TYPES, FORM_FONTS } from "@travelos/contracts/admin";
import type {
  AdminRequestFormV1Response,
  FormDraftV1,
  FormFieldType,
} from "@travelos/contracts/admin";
import { useCallback, useEffect, useState } from "react";

import {
  AdminApiError,
  adminGetRequestForm,
  adminPublishRequestForm,
  adminSaveRequestFormDraft,
  adminUnpublishRequestForm,
} from "../api.js";
import { useHasPermission } from "../permissions.js";
import { FieldList } from "./field-list.js";
import { addField, draftProblems } from "./form-draft.js";
import { FIELD_TYPE_LABELS, FONT_LABELS, STALE_MESSAGE } from "./form-labels.js";
import { FormPreview } from "./form-preview.js";
import { PublishPanel } from "./publish-panel.js";

type Form = AdminRequestFormV1Response;
type Load = "loading" | "denied" | "missing" | "error" | "ready";

const failureMessage = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.code === "CONFLICT" || error.status === 409) return STALE_MESSAGE;
    if (error.code === "ACCESS_DENIED") return "Não tem permissão para alterar formulários.";
    if (error.code === "INVALID_REQUEST")
      return "Verifique os campos do formulário e tente de novo.";
  }
  return "Não foi possível concluir a operação. Tente novamente.";
};

/** `#/definicoes/formularios/<id>`: edit one form's draft next to a live preview, then publish. */
export function FormBuilder({
  formId,
  onAuthenticationRequired,
}: {
  readonly formId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const canEdit = useHasPermission("agency.manage_settings") !== false;
  const [load, setLoad] = useState<Load>("loading");
  const [form, setForm] = useState<Form | null>(null);
  const [draft, setDraft] = useState<FormDraftV1 | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [newType, setNewType] = useState<FormFieldType>("text");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<readonly string[]>([]);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);

  const fetchForm = useCallback(async (): Promise<void> => {
    setLoad("loading");
    try {
      const loaded = await adminGetRequestForm(formId);
      setForm(loaded);
      setDraft(loaded.draft);
      setError(null);
      setLoad("ready");
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      setLoad(
        failure instanceof AdminApiError && failure.code === "ACCESS_DENIED"
          ? "denied"
          : failure instanceof AdminApiError && failure.code === "NOT_FOUND"
            ? "missing"
            : "error",
      );
    }
  }, [formId, onAuthenticationRequired]);

  useEffect(() => {
    void fetchForm();
  }, [fetchForm]);

  if (load === "loading") return <StateMessage role="status">A carregar formulário…</StateMessage>;
  if (load === "denied") {
    return (
      <EmptyState
        tone="error"
        headingLevel={2}
        title="Acesso não autorizado"
        description="Não tem permissão para consultar os formulários de pedido."
      />
    );
  }
  if (load === "missing") {
    return <EmptyState headingLevel={2} title="Formulário não encontrado" />;
  }
  if (load === "error" || form === null || draft === null) {
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={<Button onClick={() => void fetchForm()}>Tentar novamente</Button>}
      >
        Não foi possível carregar o formulário.
      </StateMessage>
    );
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(form.draft);
  const stale = error === STALE_MESSAGE;

  /** Runs a write: shows the server's refusal in plain pt-PT and keeps the draft on a failure. */
  const run = async <T,>(work: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      return await work();
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      setError(failureMessage(failure));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const save = async (): Promise<Form | null> => {
    const found = draftProblems(draft);
    setProblems(found);
    if (found.length > 0) return null;
    return run(async () => {
      const saved = await adminSaveRequestFormDraft(form.formId, {
        expectedLockVersion: form.lockVersion,
        draft,
      });
      setForm(saved);
      setDraft(saved.draft);
      return saved;
    });
  };

  const saveClicked = async (): Promise<void> => {
    if ((await save()) !== null) notify("Rascunho guardado.", "success");
  };

  const publish = async (): Promise<void> => {
    const current = dirty ? await save() : form;
    if (current === null) return;
    const published = await run(() =>
      adminPublishRequestForm(current.formId, { expectedLockVersion: current.lockVersion }),
    );
    if (published === null) return;
    setForm(published);
    setDraft(published.draft);
    notify(
      `Versão ${String(published.publishedVersion?.version ?? published.latestVersion)} publicada.`,
      "success",
    );
  };

  const unpublish = async (): Promise<void> => {
    const result = await run(() =>
      adminUnpublishRequestForm(form.formId, { expectedLockVersion: form.lockVersion }),
    );
    setConfirmUnpublish(false);
    if (result === null) return;
    setForm(result);
    notify("Formulário despublicado.", "success");
  };

  const change = (patch: Partial<FormDraftV1>): void => setDraft({ ...draft, ...patch });
  const setIntro = (value: string): void => {
    const { intro: _removed, ...rest } = draft;
    setDraft(value.trim() === "" ? rest : { ...rest, intro: value });
  };
  const added = (): void => {
    const next = addField(draft, newType);
    setDraft(next.draft);
    setSelected(next.key);
  };

  return (
    <>
      <PageHeader
        back={{ href: "#/definicoes/formularios", label: "← Formulários de pedido" }}
        title={draft.title === "" ? "Formulário sem título" : draft.title}
        description={`Endereço do formulário: ${form.slug}`}
      />
      {error === null ? null : (
        <StateMessage
          tone="error"
          role="alert"
          action={stale ? <Button onClick={() => void fetchForm()}>Recarregar</Button> : undefined}
        >
          {error}
        </StateMessage>
      )}
      {problems.length === 0 ? null : (
        <StateMessage tone="error" role="alert">
          {problems.join(" ")}
        </StateMessage>
      )}
      <div className="fb-layout">
        <div className="fb-column">
          <fieldset className="fb-edit" disabled={!canEdit}>
            <legend className="fb-sr">Editar formulário</legend>
            {canEdit ? null : (
              <StateMessage role="status">
                Só pode consultar este formulário. Alterar exige a permissão de gerir definições.
              </StateMessage>
            )}
            <Card title="Textos" className="fb-card">
              <TextField
                label="Título"
                maxLength={120}
                value={draft.title}
                onChange={(event) => change({ title: event.target.value })}
              />
              <TextArea
                label="Introdução (opcional)"
                rows={3}
                maxLength={1000}
                value={draft.intro ?? ""}
                onChange={(event) => setIntro(event.target.value)}
              />
              <TextArea
                label="Mensagem de agradecimento"
                hint="Aparece depois de o visitante enviar o pedido."
                rows={3}
                maxLength={1000}
                value={draft.thankYou}
                onChange={(event) => change({ thankYou: event.target.value })}
              />
              <TextArea
                label="Texto do consentimento"
                hint="O visitante tem de o aceitar para enviar."
                rows={3}
                maxLength={1000}
                value={draft.consentText}
                onChange={(event) => change({ consentText: event.target.value })}
              />
            </Card>
            <Card title="Aspeto" className="fb-card">
              <div className="fb-style">
                <TextField
                  label="Cor principal"
                  type="color"
                  value={draft.style.primary}
                  onChange={(event) =>
                    change({ style: { ...draft.style, primary: event.target.value } })
                  }
                />
                <Select
                  label="Tipo de letra"
                  value={draft.style.font}
                  onChange={(event) =>
                    change({
                      style: {
                        ...draft.style,
                        font: event.target.value as FormDraftV1["style"]["font"],
                      },
                    })
                  }
                >
                  {FORM_FONTS.map((font) => (
                    <option key={font} value={font}>
                      {FONT_LABELS[font]}
                    </option>
                  ))}
                </Select>
                <TextField
                  label={`Cantos arredondados (${String(draft.style.radius)} px)`}
                  type="range"
                  min={0}
                  max={24}
                  step={1}
                  value={draft.style.radius}
                  onChange={(event) =>
                    change({ style: { ...draft.style, radius: Number(event.target.value) } })
                  }
                />
              </div>
            </Card>
            <Card title="Campos" className="fb-card">
              <p className="fb-hint">
                Arraste um campo, ou use Alt + seta para cima ou para baixo, para mudar a ordem.
              </p>
              <FieldList
                draft={draft}
                selectedKey={selected}
                onSelect={setSelected}
                onChange={setDraft}
              />
              <div className="fb-add">
                <Select
                  label="Tipo de campo"
                  value={newType}
                  onChange={(event) => setNewType(event.target.value as FormFieldType)}
                >
                  {FORM_FIELD_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {FIELD_TYPE_LABELS[type]}
                    </option>
                  ))}
                </Select>
                <Button onClick={added} disabled={draft.fields.length >= 60}>
                  Adicionar campo
                </Button>
              </div>
            </Card>
            {canEdit ? (
              <div className="fb-actions fb-actions--bar">
                <Button
                  variant="primary"
                  loading={busy}
                  disabled={!dirty}
                  onClick={() => void saveClicked()}
                >
                  Guardar rascunho
                </Button>
                <Button loading={busy} onClick={() => void publish()}>
                  Publicar
                </Button>
                {dirty ? <span className="fb-hint">Alterações por guardar.</span> : null}
              </div>
            ) : null}
          </fieldset>
          {/* Outside the disabled fieldset, so read-only users can still copy the snippet. */}
          {form.publishedVersion === null ? null : (
            <PublishPanel
              slug={form.slug}
              version={form.publishedVersion.version}
              accepting={form.isAccepting}
              canEdit={canEdit}
              busy={busy}
              onUnpublish={() => setConfirmUnpublish(true)}
            />
          )}
        </div>
        <FormPreview draft={draft} />
      </div>
      {confirmUnpublish ? (
        <Dialog
          open
          title="Despublicar formulário"
          description="O formulário deixa de aceitar pedidos no site. As versões publicadas e os pedidos já recebidos mantêm-se."
          confirmLabel="Despublicar"
          tone="danger"
          busy={busy}
          onClose={() => setConfirmUnpublish(false)}
          onConfirm={() => void unpublish()}
        />
      ) : null}
    </>
  );
}
