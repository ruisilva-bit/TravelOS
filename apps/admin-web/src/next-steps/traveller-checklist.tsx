import { Button, StateMessage, StatusPill } from "@travelos/design-system";
import { useEffect, useState } from "react";

import { AdminApiError, adminPersonDocumentUrl, getAdminLeadTravellers } from "../api.js";
import type { getAdminLeadTravellers as GetTravellers } from "../api.js";
import { formatDateTimeMedium } from "../format.js";

type Travellers = Awaited<ReturnType<typeof GetTravellers>>;
type Doc = Travellers["travellers"][number]["documents"][number];

export const NO_DOCUMENT_PERMISSION = "Sem permissão para ver documentos.";

const formatSize = (bytes: number): string =>
  bytes >= 1_048_576
    ? `${(bytes / 1_048_576).toFixed(1).replace(".", ",")} MB`
    : `${String(Math.max(1, Math.round(bytes / 1024)))} KB`;

/** Image preview through an authenticated request; any other file gets an icon. */
function DocumentItem({ doc }: { readonly doc: Doc }) {
  const isImage = doc.mime.startsWith("image/") && doc.mime !== "image/heic";
  const [preview, setPreview] = useState<string | null>(null);
  const href = adminPersonDocumentUrl(doc.id);

  useEffect(() => {
    if (!isImage) return;
    let current = true;
    let objectUrl: string | null = null;
    void fetch(href, { credentials: "same-origin", cache: "no-store" })
      .then((response) => (response.ok ? response.blob() : Promise.reject(new Error("download"))))
      .then((blob) => {
        if (!current) return;
        objectUrl = URL.createObjectURL(blob);
        setPreview(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      current = false;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [href, isImage]);

  return (
    <li className="ns-doc">
      {preview !== null ? (
        <img className="ns-doc__thumb" src={preview} alt={`Pré-visualização de ${doc.filename}`} />
      ) : (
        <span className="ns-doc__icon" aria-hidden="true">
          {doc.mime === "application/pdf" ? "PDF" : "IMG"}
        </span>
      )}
      <span className="ns-doc__meta">
        <span className="ns-doc__name">{doc.filename}</span>
        <span className="ns-doc__sub">
          {formatSize(doc.sizeBytes)} · {formatDateTimeMedium(doc.uploadedAt)}
        </span>
      </span>
      <a className="ds-button ds-button--secondary" href={href} download={doc.filename}>
        Descarregar
      </a>
    </li>
  );
}

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "denied" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly data: Travellers };

/** One row per expected traveller: data complete or pending, and the documents received. */
export function TravellerChecklist({
  leadId,
  onAuthenticationRequired,
}: {
  readonly leadId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let current = true;
    void getAdminLeadTravellers(leadId).then(
      (data) => current && setState({ kind: "ready", data }),
      (failure: unknown) => {
        if (!current) return;
        if (failure instanceof AdminApiError) {
          if (failure.code === "AUTHENTICATION_REQUIRED") onAuthenticationRequired();
          if (failure.code === "ACCESS_DENIED") return setState({ kind: "denied" });
        }
        setState({ kind: "error" });
      },
    );
    return () => {
      current = false;
    };
  }, [leadId, reloadKey, onAuthenticationRequired]);

  if (state.kind === "loading")
    return <StateMessage role="status">A carregar viajantes…</StateMessage>;
  if (state.kind === "denied") return <StateMessage>{NO_DOCUMENT_PERMISSION}</StateMessage>;
  if (state.kind === "error") {
    return (
      <StateMessage
        tone="error"
        role="alert"
        action={
          <Button
            onClick={() => {
              setState({ kind: "loading" });
              setReloadKey((key) => key + 1);
            }}
          >
            Tentar novamente
          </Button>
        }
      >
        Não foi possível carregar os dados dos viajantes.
      </StateMessage>
    );
  }

  const { data } = state;
  const missing = Math.max(0, data.expected - data.travellers.length);
  return (
    <div className="ns-travellers">
      {data.rejectedSubmissions > 0 ? (
        <StateMessage tone="error" role="alert">
          O cliente enviou dados que não foi possível aceitar.
        </StateMessage>
      ) : null}
      <p className="ns-muted">
        {data.complete
          ? "Dados e documentos de todos os viajantes recebidos."
          : `${String(data.travellers.length)} de ${String(data.expected)} viajantes com dados recebidos.`}
      </p>
      <ul className="ns-list">
        {data.travellers.map((traveller) => (
          <li className="ns-traveller" key={traveller.personId}>
            <div className="ns-traveller__head">
              <strong>{`${traveller.givenName} ${traveller.familyName}`.trim()}</strong>
              <StatusPill tone={traveller.complete ? "success" : "warning"}>
                {traveller.complete ? "✓ Dados completos" : "Pendente"}
              </StatusPill>
            </div>
            {traveller.documents.length === 0 ? (
              <p className="ns-muted">Ainda sem documentos.</p>
            ) : (
              <ul className="ns-docs">
                {traveller.documents.map((doc) => (
                  <DocumentItem key={doc.id} doc={doc} />
                ))}
              </ul>
            )}
          </li>
        ))}
        {Array.from({ length: missing }, (_, index) => (
          <li className="ns-traveller" key={`missing-${String(index)}`}>
            <div className="ns-traveller__head">
              <strong>{`Viajante ${String(data.travellers.length + index + 1)}`}</strong>
              <StatusPill tone="warning">Pendente</StatusPill>
            </div>
            <p className="ns-muted">O cliente ainda não preencheu os dados.</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
