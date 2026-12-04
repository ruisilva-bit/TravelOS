import { Dialog, StateMessage, TextField, useToast } from "@travelos/design-system";
import { useCallback, useState } from "react";

import { duplicateAdminQuote, saveAdminQuoteAsTemplate } from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";
import { LeadPicker, useLeadChoices } from "./quote-lead-picker.js";

interface ReuseProps {
  readonly quoteId: string;
  readonly onClose: () => void;
  readonly onAuthenticationRequired: () => void;
}

/** "Duplicar orçamento": a new draft for the same lead, or for another lead chosen from a list. */
export function QuoteDuplicateDialog({ quoteId, onClose, onAuthenticationRequired }: ReuseProps) {
  const [other, setOther] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = useLeadChoices(
    undefined,
    !other,
    onAuthenticationRequired,
    useCallback((message: string) => setError(message), []),
  );

  const [copy, setCopy] = useState<{ id: string; skipped: number } | null>(null);
  const open = (id: string): void => {
    window.location.hash = `#/orcamentos/${encodeURIComponent(id)}`;
    onClose();
  };

  const duplicate = async (): Promise<void> => {
    if (other && selected === null) {
      setError("Escolha o pedido para onde copiar o orçamento.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const copy = await duplicateAdminQuote(quoteId, other ? { leadId: selected } : {});
      const skipped = copy.imagesSkipped ?? 0;
      if (skipped > 0) {
        setCopy({ id: copy.quote.id, skipped });
        setBusy(false);
        return;
      }
      open(copy.quote.id);
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      setError(crmErrorMessage(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Duplicar orçamento"
      description="Cria um rascunho novo com as linhas, a proposta e as imagens. O original não muda."
      confirmLabel={copy === null ? "Duplicar" : "Abrir a cópia"}
      busy={busy}
      onClose={copy === null ? onClose : () => open(copy.id)}
      onConfirm={() => (copy === null ? void duplicate() : open(copy.id))}
    >
      {copy === null ? null : (
        <StateMessage role="status">
          {copy.skipped === 1
            ? "1 imagem não foi copiada."
            : `${String(copy.skipped)} imagens não foram copiadas.`}
        </StateMessage>
      )}
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <fieldset className="q-dup-choice">
        <legend className="sr-only">Para que pedido?</legend>
        <label>
          <input type="radio" name="dup-target" checked={!other} onChange={() => setOther(false)} />{" "}
          Mesmo pedido
        </label>
        <label>
          <input type="radio" name="dup-target" checked={other} onChange={() => setOther(true)} />{" "}
          Outro pedido
        </label>
      </fieldset>
      {!other ? null : choices === null ? (
        <StateMessage role="status">A carregar pedidos…</StateMessage>
      ) : (
        <LeadPicker choices={choices} selected={selected} onSelect={setSelected} />
      )}
    </Dialog>
  );
}

/** "Guardar como modelo": keeps lines and proposal texts, no customer and no dates. */
export function QuoteTemplateDialog({
  quoteId,
  title,
  onClose,
  onAuthenticationRequired,
}: ReuseProps & { readonly title: string }) {
  const { notify } = useToast();
  const [name, setName] = useState(title.slice(0, 120));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await saveAdminQuoteAsTemplate(quoteId, { name: name.trim() });
      notify("Modelo guardado.", "success");
      onClose();
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      setError(crmErrorMessage(failure));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      title="Guardar como modelo"
      description="O modelo guarda as linhas e os textos da proposta, sem cliente nem datas."
      confirmLabel="Guardar modelo"
      busy={busy}
      confirmDisabled={name.trim() === ""}
      onClose={onClose}
      onConfirm={() => void save()}
    >
      {error === null ? null : (
        <StateMessage tone="error" role="alert">
          {error}
        </StateMessage>
      )}
      <TextField
        label="Nome do modelo"
        value={name}
        maxLength={120}
        onChange={(event) => setName(event.target.value)}
      />
    </Dialog>
  );
}
