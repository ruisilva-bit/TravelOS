import {
  Button,
  CategoryChip,
  Dialog,
  EmptyState,
  PageHeader,
  Select,
  StateMessage,
  Table,
  Tabs,
  TextField,
  ToastProvider,
  formatMoney,
  useToast,
} from "@travelos/design-system";
import { useCallback, useEffect, useState } from "react";

import { AdminApiError, archiveAdminCatalogItem, listAdminCatalogItems } from "../api.js";
import { isAuthenticationRequired } from "../crm-shared.js";
import { useHasPermission } from "../permissions.js";
import {
  CATEGORY_CHIP_LABELS,
  CATEGORY_LABELS,
  CATEGORY_ORDER,
  categoryTone,
  minorToDecimal,
} from "../quote-format.js";
import { CatalogThumb, type CatalogItem } from "./catalog-cells.js";
import { HotelSearchDialog } from "../places/hotel-search-dialog.js";
import { CatalogItemDialog } from "./catalog-item-dialog.js";
import { TemplatesTab } from "./templates-tab.js";

type Load =
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly items: readonly CatalogItem[] };

const price = (minor: string | null, currency: string): string =>
  minor === null ? "—" : formatMoney(minorToDecimal(minor, currency), currency);

function CatalogTab({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const canEdit = useHasPermission("quote.edit") !== false;
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [state, setState] = useState<Load>({ kind: "loading" });
  const [editing, setEditing] = useState<CatalogItem | "new" | null>(null);
  const [archiving, setArchiving] = useState<CatalogItem | null>(null);
  const [findingHotel, setFindingHotel] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      listAdminCatalogItems({ q: q.trim(), category, limit: 100 }).then(
        (page) => current && setState({ kind: "ready", items: page.items }),
        (failure: unknown) => {
          if (!current) return;
          if (isAuthenticationRequired(failure)) onAuthenticationRequired();
          setState(
            failure instanceof AdminApiError && failure.code === "ACCESS_DENIED"
              ? { kind: "denied" }
              : { kind: "error" },
          );
        },
      );
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [q, category, reloadKey, onAuthenticationRequired]);

  const reload = useCallback(() => setReloadKey((key) => key + 1), []);

  const archive = async (): Promise<void> => {
    const item = archiving;
    setArchiving(null);
    if (item === null) return;
    try {
      await archiveAdminCatalogItem(item.id, item.lockVersion);
      notify("Item arquivado.", "success");
    } catch {
      notify("Não foi possível arquivar. A lista foi atualizada.", "danger");
    }
    reload();
  };

  if (state.kind === "denied")
    return (
      <EmptyState
        tone="error"
        headingLevel={2}
        title="Acesso não autorizado"
        description="Não tem permissão para consultar o catálogo."
      />
    );

  return (
    <>
      <div className="cat-filters">
        <TextField
          label="Procurar"
          type="search"
          value={q}
          onChange={(event) => setQ(event.target.value)}
        />
        <Select label="Categoria" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">Todas</option>
          {CATEGORY_ORDER.map((value) => (
            <option key={value} value={value}>
              {CATEGORY_LABELS[value]}
            </option>
          ))}
        </Select>
        {canEdit ? (
          <>
            <Button variant="primary" onClick={() => setEditing("new")}>
              Novo item
            </Button>
            <Button onClick={() => setFindingHotel(true)}>Procurar hotel</Button>
          </>
        ) : null}
      </div>
      {!canEdit ? <StateMessage role="status">Só pode consultar o catálogo.</StateMessage> : null}
      {state.kind === "error" ? (
        <StateMessage
          tone="error"
          role="alert"
          action={<Button onClick={reload}>Tentar novamente</Button>}
        >
          Não foi possível carregar o catálogo.
        </StateMessage>
      ) : (
        <Table<CatalogItem>
          caption="Catálogo de serviços"
          loading={state.kind === "loading"}
          rows={state.kind === "ready" ? state.items : []}
          getRowKey={(item) => item.id}
          empty={
            <EmptyState
              headingLevel={2}
              title="Catálogo vazio"
              description="Guarde linhas dos orçamentos no catálogo (menu da linha) ou crie itens aqui."
            />
          }
          columns={[
            {
              key: "image",
              header: <span className="sr-only">Imagem</span>,
              cell: (item) => <CatalogThumb item={item} />,
            },
            { key: "service", header: "Serviço", cell: (item) => item.service },
            { key: "supplier", header: "Fornecedor", cell: (item) => item.supplierName ?? "—" },
            {
              key: "category",
              header: "Categoria",
              cell: (item) => (
                <CategoryChip tone={categoryTone(item.category)}>
                  {CATEGORY_CHIP_LABELS[item.category]}
                </CategoryChip>
              ),
            },
            {
              key: "net",
              header: "NET",
              align: "right",
              cell: (i) => price(i.netSupplierMinor, i.currency),
            },
            {
              key: "rec",
              header: "Recomendado",
              align: "right",
              cell: (i) => price(i.recommendedMinor, i.currency),
            },
            {
              key: "pvp",
              header: "PVP",
              align: "right",
              cell: (i) => price(i.pvpMinor, i.currency),
            },
            { key: "uses", header: "Usos", align: "right", cell: (item) => String(item.useCount) },
            {
              key: "actions",
              header: <span className="sr-only">Ações</span>,
              cell: (item) =>
                canEdit ? (
                  <span className="cat-actions">
                    <Button
                      variant="ghost"
                      aria-label={`Editar ${item.service}`}
                      onClick={() => setEditing(item)}
                    >
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      aria-label={`Arquivar ${item.service}`}
                      onClick={() => setArchiving(item)}
                    >
                      Arquivar
                    </Button>
                  </span>
                ) : null,
            },
          ]}
        />
      )}
      {editing === null ? null : (
        <CatalogItemDialog
          item={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onAuthenticationRequired={onAuthenticationRequired}
          onImagesChanged={reload}
          onSaved={() => {
            setEditing(null);
            notify("Catálogo atualizado.", "success");
            reload();
          }}
        />
      )}
      {findingHotel ? (
        <HotelSearchDialog
          mode="catalog"
          onClose={() => setFindingHotel(false)}
          onAuthenticationRequired={onAuthenticationRequired}
          onCatalogAdded={(place) => {
            notify(`«${place.name}» adicionado ao catálogo.`, "success");
            reload();
          }}
        />
      ) : null}
      <Dialog
        open={archiving !== null}
        tone="danger"
        title="Arquivar item?"
        description={
          archiving === null
            ? undefined
            : `“${archiving.service}” deixa de aparecer nas sugestões. As linhas já criadas não mudam.`
        }
        confirmLabel="Arquivar"
        onClose={() => setArchiving(null)}
        onConfirm={() => void archive()}
      />
    </>
  );
}

/** `#/definicoes/catalogo`: the agency's reusable services and quote templates. */
export function CatalogSettingsView({
  onAuthenticationRequired,
}: {
  readonly onAuthenticationRequired: () => void;
}) {
  return (
    <ToastProvider>
      <PageHeader
        title="Catálogo"
        description="Serviços e modelos de orçamento reutilizáveis."
        back={{ href: "#/definicoes", label: "← Voltar às definições" }}
      />
      <Tabs
        label="Áreas do catálogo"
        tabs={[
          {
            id: "catalogo",
            label: "Catálogo",
            panel: <CatalogTab onAuthenticationRequired={onAuthenticationRequired} />,
          },
          {
            id: "modelos",
            label: "Modelos",
            panel: <TemplatesTab onAuthenticationRequired={onAuthenticationRequired} />,
          },
        ]}
      />
    </ToastProvider>
  );
}
