import { Button, Dialog, SectionHeading, StateMessage, useToast } from "@travelos/design-system";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DragEvent } from "react";

import {
  AdminApiError,
  adminTripDocumentUrl,
  deleteAdminTripDocument,
  getAdminTripDocuments,
  publishAdminTripDocuments,
  unpublishAdminTripDocuments,
  uploadAdminTripDocument,
} from "../api.js";
import type {
  getAdminTripDocuments as GetDocs,
  publishAdminTripDocuments as Publish,
} from "../api.js";
import { formatDateTimeMedium } from "../format.js";
import { TOO_MANY_LINKS_MESSAGE } from "./next-steps.js";
import { ReadyMessageDialog } from "./ready-message-dialog.js";

type Docs = Awaited<ReturnType<typeof GetDocs>>;
type Published = Awaited<ReturnType<typeof Publish>>;

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const ACCEPTED_TYPES = ["application/pdf", "image/jpeg", "image/png"];
export const GATEWAY_REQUIRED_MESSAGE =
  "A publicação precisa da ligação ao site (ainda não ativa).";

/** Client-side check before sending; null when the file can go. */
export const documentFileProblem = (file: {
  name: string;
  type: string;
  size: number;
}): string | null => {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    return `«${file.name}» não é PDF, JPG ou PNG.`;
  }
  if (file.size === 0) return `«${file.name}» está vazio.`;
  if (file.size > MAX_DOCUMENT_BYTES) return `«${file.name}» tem mais de 10 MB.`;
  return null;
};

const failureMessage = (error: unknown): string => {
  if (error instanceof AdminApiError) {
    if (error.reason === "TOO_MANY_LINKS") return TOO_MANY_LINKS_MESSAGE;
    if (error.reason === "GATEWAY_REQUIRED") return GATEWAY_REQUIRED_MESSAGE;
    if (error.reason === "NO_DOCUMENTS")
      return "Carregue pelo menos um documento antes de publicar.";
    if (error.reason === "TOO_MANY_DOCUMENTS")
      return "Cada viagem pode ter no máximo 20 documentos.";
    if (error.reason === "INVALID_FILE")
      return "O ficheiro não é válido. Use PDF, JPG ou PNG até 10 MB.";
    if (error.reason === "DOCUMENTS_UNAVAILABLE") {
      return "O arquivo de documentos não está disponível neste momento.";
    }
    if (error.code === "ACCESS_DENIED") return "Não tem permissão para esta operação.";
    if (error.code === "NETWORK_FAILURE" || error.code === "UNAVAILABLE") return error.message;
  }
  return "Não foi possível concluir a operação. Tente novamente.";
};

/** "Documentação" of a trip: vouchers for the customer, published through the website. Needs a ToastProvider. */
export function TripDocuments({
  tripId,
  onAuthenticationRequired,
}: {
  readonly tripId: string;
  readonly onAuthenticationRequired: () => void;
}) {
  const { notify } = useToast();
  const [docs, setDocs] = useState<Docs | null>(null);
  const [denied, setDenied] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [errors, setErrors] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [toDelete, setToDelete] = useState<Docs["documents"][number] | null>(null);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [published, setPublished] = useState<Published | null>(null);
  const input = useRef<HTMLInputElement | null>(null);

  const fail = useCallback(
    (failure: unknown): string => {
      if (failure instanceof AdminApiError && failure.code === "AUTHENTICATION_REQUIRED") {
        onAuthenticationRequired();
      }
      return failureMessage(failure);
    },
    [onAuthenticationRequired],
  );

  const load = useCallback(async (): Promise<void> => {
    try {
      setDocs(await getAdminTripDocuments(tripId));
      setLoadError(false);
    } catch (failure) {
      if (failure instanceof AdminApiError && failure.code === "ACCESS_DENIED") setDenied(true);
      else {
        fail(failure);
        setLoadError(true);
      }
    }
  }, [tripId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (files: readonly File[]): Promise<void> => {
    const problems: string[] = [];
    const valid = files.filter((file) => {
      const problem = documentFileProblem(file);
      if (problem !== null) problems.push(problem);
      return problem === null;
    });
    setErrors(problems);
    if (valid.length === 0) return;
    setBusy(true);
    let sent = 0;
    for (const file of valid) {
      try {
        await uploadAdminTripDocument(tripId, file);
        sent += 1;
      } catch (failure) {
        problems.push(`«${file.name}»: ${fail(failure)}`);
      }
    }
    setErrors([...problems]);
    if (sent > 0)
      notify(
        sent === 1 ? "Documento carregado." : `${String(sent)} documentos carregados.`,
        "success",
      );
    await load();
    setBusy(false);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    setDragging(false);
    if (busy) return;
    void upload(Array.from(event.dataTransfer.files));
  };

  const run = async (work: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setErrors([]);
    try {
      await work();
    } catch (failure) {
      setErrors([fail(failure)]);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (): Promise<void> => {
    const doc = toDelete;
    if (doc === null) return;
    setToDelete(null);
    await run(async () => {
      await deleteAdminTripDocument(tripId, doc.id);
      notify("Documento apagado.", "success");
      await load();
    });
  };

  const publish = (): Promise<void> =>
    run(async () => {
      setPublished(await publishAdminTripDocuments(tripId));
      await load();
    });

  const unpublish = async (): Promise<void> => {
    setConfirmUnpublish(false);
    await run(async () => {
      await unpublishAdminTripDocuments(tripId);
      notify("Documentação despublicada. O link deixou de funcionar.", "success");
      await load();
    });
  };

  return (
    <section className="ns-section" aria-labelledby="trip-docs-heading">
      <SectionHeading id="trip-docs-heading" title="Documentação" />
      {denied ? (
        <StateMessage>Sem permissão para ver a documentação desta viagem.</StateMessage>
      ) : (
        <>
          <p className="ns-muted">
            Carregue vouchers e bilhetes (PDF, JPG ou PNG, até 10 MB cada). Ao publicar, o cliente
            recebe um link para os consultar.
          </p>
          {errors.length === 0 ? null : (
            <StateMessage tone="error" role="alert">
              <ul className="ns-errors">
                {errors.map((text, index) => (
                  <li key={`${String(index)}-${text}`}>{text}</li>
                ))}
              </ul>
            </StateMessage>
          )}
          {loadError ? (
            <StateMessage
              tone="error"
              role="alert"
              action={<Button onClick={() => void load()}>Tentar novamente</Button>}
            >
              Não foi possível carregar a documentação.
            </StateMessage>
          ) : null}
          <div
            className={`ns-drop${dragging ? " ns-drop--active" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <p>Arraste ficheiros para aqui ou</p>
            <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
              Escolher ficheiros
            </Button>
            <input
              ref={input}
              className="ns-drop__input"
              type="file"
              multiple
              accept="application/pdf,image/jpeg,image/png"
              aria-label="Carregar documentos"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                void upload(files);
              }}
            />
          </div>
          {docs === null ? null : docs.documents.length === 0 ? (
            <StateMessage>Ainda não há documentos carregados.</StateMessage>
          ) : (
            <ul className="ns-docs">
              {docs.documents.map((doc) => (
                <li className="ns-doc" key={doc.id}>
                  <span className="ns-doc__icon" aria-hidden="true">
                    {doc.mime === "application/pdf" ? "PDF" : "IMG"}
                  </span>
                  <span className="ns-doc__meta">
                    <span className="ns-doc__name">{doc.filename}</span>
                    <span className="ns-doc__sub">{formatDateTimeMedium(doc.uploadedAt)}</span>
                  </span>
                  <a
                    className="ds-button ds-button--secondary"
                    href={adminTripDocumentUrl(tripId, doc.id)}
                    download={doc.filename}
                  >
                    Descarregar
                  </a>
                  <Button variant="ghost" disabled={busy} onClick={() => setToDelete(doc)}>
                    Apagar
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="admin-form__actions">
            <Button
              variant="primary"
              disabled={busy || docs === null || docs.documents.length === 0}
              onClick={() => void publish()}
            >
              Publicar documentação
            </Button>
            {docs?.published === true ? (
              <Button variant="secondary" disabled={busy} onClick={() => setConfirmUnpublish(true)}>
                Despublicar
              </Button>
            ) : null}
            {docs?.published === true ? (
              <span className="ns-muted">
                Publicada: o cliente já pode consultar os documentos.
              </span>
            ) : null}
          </div>
        </>
      )}
      <Dialog
        open={toDelete !== null}
        title="Apagar documento?"
        description={
          toDelete === null
            ? ""
            : `«${toDelete.filename}» deixa de estar disponível para o cliente.`
        }
        confirmLabel="Apagar"
        tone="danger"
        onClose={() => setToDelete(null)}
        onConfirm={() => void remove()}
      />
      <Dialog
        open={confirmUnpublish}
        title="Despublicar documentação?"
        description="O link enviado ao cliente deixa de funcionar."
        confirmLabel="Despublicar"
        tone="danger"
        onClose={() => setConfirmUnpublish(false)}
        onConfirm={() => void unpublish()}
      />
      {published === null ? null : published.message === null ? (
        <Dialog
          open
          title="Documentação publicada"
          description={`Link para o cliente (válido até ${formatDateTimeMedium(published.expiresAt)}): ${published.url}`}
          confirmLabel="Copiar link"
          cancelLabel="Fechar"
          onClose={() => setPublished(null)}
          onConfirm={() => {
            const link = published.url;
            setPublished(null);
            void navigator.clipboard.writeText(link).then(
              () => notify("Link copiado.", "success"),
              () => notify("Não foi possível copiar o link.", "danger"),
            );
          }}
        />
      ) : (
        <ReadyMessageDialog
          title="Documentação publicada"
          description={`O link é válido até ${formatDateTimeMedium(published.expiresAt)}.`}
          message={published.message}
          onClose={() => setPublished(null)}
        />
      )}
    </section>
  );
}
