import { Button, Card, StatusPill, useToast } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { getAdminGatewayStatus } from "../api.js";
import { embedSnippet } from "./form-draft.js";
import { PLACEHOLDER_ORIGIN } from "./form-labels.js";

/** Shown once the form has a published version: which version, and the code to paste in the website. */
export function PublishPanel({
  slug,
  version,
  accepting,
  canEdit,
  busy,
  onUnpublish,
}: {
  readonly slug: string;
  readonly version: number;
  readonly accepting: boolean;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly onUnpublish: () => void;
}) {
  const { notify } = useToast();
  const [origin, setOrigin] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    void getAdminGatewayStatus().then(
      (status) => {
        if (current) setOrigin(status.publicBaseUrl ?? null);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, []);

  const snippet = embedSnippet(slug, origin ?? PLACEHOLDER_ORIGIN);
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(snippet);
      notify("Código copiado.", "success");
    } catch {
      notify("Não foi possível copiar. Selecione o código e copie à mão.", "danger");
    }
  };

  return (
    <Card
      title={`Versão ${String(version)} publicada`}
      className="fb-card"
      actions={
        <StatusPill tone={accepting ? "success" : "warning"}>
          {accepting ? "A receber pedidos" : "Despublicado"}
        </StatusPill>
      }
    >
      <p className="fb-hint">Cole este código na página do seu site onde quer o formulário.</p>
      <pre className="fb-snippet" tabIndex={0} aria-label="Código para incorporar no site">
        <code>{snippet}</code>
      </pre>
      {origin === null ? (
        <p className="fb-hint">
          O endereço fica disponível quando a ligação ao site estiver ativa.
        </p>
      ) : null}
      <div className="fb-actions">
        <Button onClick={() => void copy()}>Copiar</Button>
        {canEdit && accepting ? (
          <Button variant="ghost" loading={busy} onClick={onUnpublish}>
            Despublicar
          </Button>
        ) : null}
      </div>
    </Card>
  );
}
