import { TextField } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { listAdminLeads } from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";

export interface LeadChoice {
  readonly id: string;
  readonly name: string;
  readonly detail?: string | undefined;
}

/** Qualified leads to choose from (a quote always belongs to a lead). `given` skips the request. */
export function useLeadChoices(
  given: readonly LeadChoice[] | undefined,
  skip: boolean,
  onAuthenticationRequired: () => void,
  onError: (message: string) => void,
): readonly LeadChoice[] | null {
  const [choices, setChoices] = useState<readonly LeadChoice[] | null>(given ?? null);
  useEffect(() => {
    if (given !== undefined || skip) return;
    let current = true;
    void listAdminLeads({ limit: 50, cursor: null, state: "QUALIFIED" }).then(
      (page) => {
        if (!current) return;
        setChoices(
          page.items.map((lead) => ({
            id: lead.id,
            name: `${lead.contactGivenName} ${lead.contactFamilyName}`.trim(),
            detail: lead.contactEmail ?? lead.contactPhone ?? undefined,
          })),
        );
      },
      (failure: unknown) => {
        if (!current) return;
        if (isAuthenticationRequired(failure)) onAuthenticationRequired();
        setChoices([]);
        onError(crmErrorMessage(failure));
      },
    );
    return () => {
      current = false;
    };
  }, [given, skip, onAuthenticationRequired, onError]);
  return choices;
}

/** Searchable list of leads; the chosen one is `aria-pressed`. */
export function LeadPicker({
  choices,
  selected,
  onSelect,
}: {
  readonly choices: readonly LeadChoice[];
  readonly selected: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const visible = choices.filter(
    (lead) => needle === "" || lead.name.toLowerCase().includes(needle),
  );
  return (
    <div className="q-leadpicker">
      {choices.length > 6 ? (
        <TextField
          label="Procurar pedido"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      ) : null}
      {visible.length === 0 ? (
        <p className="q-leadpicker__empty">
          {choices.length === 0
            ? "Não há pedidos qualificados. Qualifique um pedido para criar um orçamento."
            : "Nenhum pedido corresponde à pesquisa."}
        </p>
      ) : (
        <ul aria-label="Pedidos">
          {visible.map((lead) => (
            <li key={lead.id}>
              <button
                type="button"
                aria-pressed={selected === lead.id}
                onClick={() => onSelect(lead.id)}
              >
                <span>{lead.name}</span>
                {lead.detail === undefined ? null : <small>{lead.detail}</small>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
