import { Dialog, Select, StateMessage } from "@travelos/design-system";
import { useCallback, useEffect, useState } from "react";

import {
  AdminApiError,
  createAdminQuote,
  createAdminQuoteFromTemplate,
  listAdminQuoteTemplates,
} from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";
import { LeadPicker, useLeadChoices } from "./quote-lead-picker.js";
import type { LeadChoice } from "./quote-lead-picker.js";

export type { LeadChoice } from "./quote-lead-picker.js";

export const QUOTE_LEAD_NOT_QUALIFIED_MESSAGE =
  "Não foi possível criar o orçamento. Confirme que o pedido está qualificado e ligado a um cliente.";

type Template = Awaited<ReturnType<typeof listAdminQuoteTemplates>>["items"][number];

export interface QuoteCreateDialogProps {
  /** Leads to choose from. When absent, qualified leads are loaded. */
  readonly leads?: readonly LeadChoice[];
  /** Pre-selected lead (opened from a lead or customer page). */
  readonly presetLeadId?: string;
  readonly onClose: () => void;
  readonly onAuthenticationRequired: () => void;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "Novo orçamento": pick the pedido (and optionally a template) and open the editor. */
export function QuoteCreateDialog({
  leads,
  presetLeadId,
  onClose,
  onAuthenticationRequired,
}: QuoteCreateDialogProps) {
  const [selected, setSelected] = useState<string | null>(presetLeadId ?? null);
  const [templates, setTemplates] = useState<readonly Template[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = useLeadChoices(
    leads,
    presetLeadId !== undefined,
    onAuthenticationRequired,
    useCallback((message: string) => setError(message), []),
  );

  useEffect(() => {
    let current = true;
    // Templates are optional: without permission (or on failure) the section simply stays hidden.
    void listAdminQuoteTemplates().then(
      (page) => current && setTemplates(page.items),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const template = templates.find((entry) => entry.id === templateId);

  const create = async (): Promise<void> => {
    if (selected === null) {
      setError("Escolha um pedido para continuar.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const quote =
        template === undefined
          ? await createAdminQuote({ leadId: selected })
          : (await createAdminQuoteFromTemplate({ templateId: template.id, leadId: selected }))
              .quote;
      window.location.hash = `#/orcamentos/${encodeURIComponent(quote.id)}`;
      onClose();
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      setError(
        failure instanceof AdminApiError &&
          (failure.code === "CONFLICT" || failure.code === "INVALID_REQUEST")
          ? QUOTE_LEAD_NOT_QUALIFIED_MESSAGE
          : crmErrorMessage(failure),
      );
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Novo orçamento"
      description="O orçamento fica ligado a este pedido e ao respetivo cliente. Destino, datas e número de viajantes vêm do pedido, quando existem; o título fica «Destino · Cliente»."
      confirmLabel="Criar orçamento"
      busy={busy}
      onClose={onClose}
      onConfirm={() => void create()}
    >
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      {presetLeadId !== undefined && leads === undefined ? (
        <p>Será criado um orçamento para este pedido.</p>
      ) : choices === null ? (
        <StateMessage role="status">A carregar pedidos…</StateMessage>
      ) : (
        <LeadPicker choices={choices} selected={selected} onSelect={setSelected} />
      )}
      {templates.length === 0 ? null : (
        <div className="q-template-pick">
          <Select
            label="A partir de um modelo"
            value={templateId}
            onChange={(event) => setTemplateId(event.target.value)}
          >
            <option value="">Sem modelo (orçamento em branco)</option>
            {templates.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </Select>
          {template === undefined ? null : (
            <p role="status" className="q-template-pick__preview">
              {plural(template.lineCount, "linha", "linhas")}
              {template.dayCount > 0 ? `, ${plural(template.dayCount, "dia", "dias")}` : ""}. As
              datas seguem a viagem do pedido.
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
