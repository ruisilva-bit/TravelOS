import { Button } from "@travelos/design-system";

import type { UploadItem } from "./use-image-list.js";

/** The status line, the error and the uploads in progress of a picture gallery (quote or catalog item). */
export function GalleryNotices({
  status,
  error,
  uploads,
  onDismiss,
}: {
  readonly status: string;
  readonly error: string | null;
  readonly uploads: readonly UploadItem[];
  readonly onDismiss: (key: number) => void;
}) {
  return (
    <>
      <p className="qg-status" role="status" aria-live="polite">
        {status}
      </p>
      {error === null ? null : (
        <p className="qg-error" role="alert">
          {error}
        </p>
      )}
      {uploads.length > 0 ? (
        <ul className="qg-uploads" aria-label="Envios em curso">
          {uploads.map((item) => (
            <li key={item.key} className={item.status === "failed" ? "qg-upload--failed" : ""}>
              {item.status === "uploading" ? (
                <span role="status">{`A enviar ${item.name}…`}</span>
              ) : (
                <span role="alert">{item.message}</span>
              )}
              {item.status === "failed" ? (
                <Button variant="ghost" onClick={() => onDismiss(item.key)}>
                  Fechar
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
