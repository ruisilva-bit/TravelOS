import { Button, Dialog, EmptyState, StateMessage, Table, useToast } from "@travelos/design-system";
import { useCallback, useEffect, useState } from "react";

import { archiveAdminQuoteTemplate, listAdminQuoteTemplates } from "../api.js";
import { isAuthenticationRequired } from "../crm-shared.js";
import { formatDate } from "../format.js";
import { useHasPermission } from "../permissions.js";

type Template = Awaited<ReturnType<typeof listAdminQuoteTemplates>>["items"][number];

/** Quote templates: listed newest first; archiving removes them from "Novo orçamento". */
export function TemplatesTab({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const canEdit = useHasPermission("quote.edit") !== false;
  const [items, setItems] = useState<readonly Template[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [archiving, setArchiving] = useState<Template | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    let current = true;
    listAdminQuoteTemplates().then(
      (page) => {
        if (!current) return;
        setItems(page.items);
        setFailed(false);
      },
      (failure: unknown) => {
        if (!current) return;
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [reloadKey, onAuthenticationRequired]);

  const archive = async (): Promise<void> => {
    const template = archiving;
    setArchiving(null);
    if (template === null) return;
    try {
      await archiveAdminQuoteTemplate(template.id);
      notify("Modelo arquivado.", "success");
    } catch {
      notify("Não foi possível arquivar o modelo.", "danger");
    }
    reload();
  };

  if (failed)
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={<Button onClick={reload}>Tentar novamente</Button>}
      >
        Não foi possível carregar os modelos.
      </StateMessage>
    );

  return (
    <>
      <Table<Template>
        caption="Modelos de orçamento"
        loading={items === null}
        rows={items ?? []}
        getRowKey={(template) => template.id}
        empty={
          <EmptyState
            headingLevel={2}
            title="Sem modelos"
            description="Num orçamento, use o menu «⋯» e «Guardar como modelo»."
          />
        }
        columns={[
          { key: "name", header: "Nome", cell: (template) => template.name },
          { key: "lines", header: "Linhas", align: "right", cell: (t) => String(t.lineCount) },
          { key: "days", header: "Dias", align: "right", cell: (t) => String(t.dayCount) },
          {
            key: "created",
            header: "Criado em",
            cell: (t) => formatDate(t.createdAt.slice(0, 10)),
          },
          {
            key: "actions",
            header: <span className="sr-only">Ações</span>,
            cell: (template) =>
              canEdit ? (
                <Button
                  variant="ghost"
                  aria-label={`Arquivar modelo ${template.name}`}
                  onClick={() => setArchiving(template)}
                >
                  Arquivar
                </Button>
              ) : null,
          },
        ]}
      />
      <Dialog
        open={archiving !== null}
        tone="danger"
        title="Arquivar modelo?"
        description={
          archiving === null
            ? undefined
            : `“${archiving.name}” deixa de aparecer em «Novo orçamento». Os orçamentos já criados não mudam.`
        }
        confirmLabel="Arquivar"
        onClose={() => setArchiving(null)}
        onConfirm={() => void archive()}
      />
    </>
  );
}
