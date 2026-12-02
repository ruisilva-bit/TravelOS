import {
  Button,
  Dialog,
  EmptyState,
  PageHeader,
  StateMessage,
  StatusPill,
  TextField,
} from "@travelos/design-system";
import type { AdminRequestFormSummaryV1 } from "@travelos/contracts/admin";
import { useCallback, useEffect, useState } from "react";

import { AdminApiError, adminCreateRequestForm, adminListRequestForms } from "../api.js";
import { formatDateTimeMedium } from "../format.js";
import { useHasPermission } from "../permissions.js";

const SLUG = /^[a-z0-9-]{3,40}$/u;

/** "Férias em família!" becomes "ferias-em-familia": lowercase, no accents, hyphens only. */
export const slugFromTitle = (title: string): string =>
  title
    .normalize("NFD")
    .replace(/[̀-ͯ]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 40);

const stateOf = (
  form: AdminRequestFormSummaryV1,
): { label: string; tone: "success" | "warning" | "neutral" } =>
  form.isAccepting
    ? { label: "Publicado", tone: "success" }
    : form.latestVersion > 0
      ? { label: "Despublicado", tone: "warning" }
      : { label: "Rascunho", tone: "neutral" };

function NewFormDialog({
  onClose,
  onCreated,
  onAuthenticationRequired,
}: {
  readonly onClose: () => void;
  readonly onCreated: (formId: string) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slugValue = slugEdited ? slug : slugFromTitle(title);
  const slugOk = SLUG.test(slugValue);

  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const created = await adminCreateRequestForm({ slug: slugValue, title: title.trim() });
      onCreated(created.formId);
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      setError(
        failure instanceof AdminApiError && failure.reason === "SLUG_TAKEN"
          ? "Já existe um formulário com este endereço. Escolha outro."
          : "Não foi possível criar o formulário. Tente novamente.",
      );
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Novo formulário"
      confirmLabel="Criar formulário"
      busy={busy}
      confirmDisabled={title.trim() === "" || !slugOk}
      onClose={onClose}
      onConfirm={() => void create()}
    >
      <TextField
        label="Título"
        maxLength={120}
        value={title}
        onChange={(event) => setTitle(event.target.value)}
      />
      <TextField
        label="Endereço do formulário"
        hint="Só letras minúsculas, números e hífenes (3 a 40). Não muda depois de criado."
        maxLength={40}
        value={slugValue}
        error={
          slugValue !== "" && !slugOk
            ? "Use 3 a 40 letras minúsculas, números ou hífenes."
            : undefined
        }
        onChange={(event) => {
          setSlugEdited(true);
          setSlug(event.target.value);
        }}
      />
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
    </Dialog>
  );
}

/** `#/definicoes/formularios`: every request form with its state and latest version. */
export function FormsList({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const canEdit = useHasPermission("agency.manage_settings") !== false;
  const [forms, setForms] = useState<readonly AdminRequestFormSummaryV1[] | null>(null);
  const [state, setState] = useState<"loading" | "denied" | "error" | "ready">("loading");
  const [creating, setCreating] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    setState("loading");
    try {
      setForms((await adminListRequestForms()).forms);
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
    void reload();
  }, [reload]);

  return (
    <>
      <PageHeader
        back={{ href: "#/definicoes", label: "← Definições" }}
        title="Formulários de pedido"
        description="Os formulários que mostra no site. Cada pedido recebido chega ao quadro de pedidos."
        actions={
          canEdit ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              Novo formulário
            </Button>
          ) : undefined
        }
      />
      {state === "loading" ? (
        <StateMessage role="status">A carregar formulários…</StateMessage>
      ) : null}
      {state === "denied" ? (
        <EmptyState
          tone="error"
          headingLevel={2}
          title="Acesso não autorizado"
          description="Não tem permissão para consultar os formulários de pedido."
        />
      ) : null}
      {state === "error" ? (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={() => void reload()}>Tentar novamente</Button>}
        >
          Não foi possível carregar os formulários.
        </StateMessage>
      ) : null}
      {state === "ready" && forms !== null && forms.length === 0 ? (
        <EmptyState
          headingLevel={2}
          title="Ainda não tem formulários"
          description="Crie o primeiro para receber pedidos pelo site."
        />
      ) : null}
      {state === "ready" && forms !== null && forms.length > 0 ? (
        <div className="fb-table-wrap">
          <table className="ds-table fb-table">
            <thead>
              <tr>
                <th scope="col">Título</th>
                <th scope="col">Endereço</th>
                <th scope="col">Estado</th>
                <th scope="col">Última versão</th>
                <th scope="col">Atualizado</th>
              </tr>
            </thead>
            <tbody>
              {forms.map((form) => {
                const status = stateOf(form);
                return (
                  <tr key={form.formId}>
                    <th scope="row">
                      <a href={`#/definicoes/formularios/${form.formId}`}>{form.title}</a>
                    </th>
                    <td data-label="Endereço">
                      <code>{form.slug}</code>
                    </td>
                    <td data-label="Estado">
                      <StatusPill tone={status.tone}>{status.label}</StatusPill>
                    </td>
                    <td data-label="Última versão">
                      {form.latestVersion === 0 ? "—" : `Versão ${String(form.latestVersion)}`}
                    </td>
                    <td data-label="Atualizado">{formatDateTimeMedium(form.updatedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      {creating ? (
        <NewFormDialog
          onClose={() => setCreating(false)}
          onAuthenticationRequired={onAuthenticationRequired}
          onCreated={(formId) => {
            setCreating(false);
            window.location.hash = `#/definicoes/formularios/${formId}`;
          }}
        />
      ) : null}
    </>
  );
}
