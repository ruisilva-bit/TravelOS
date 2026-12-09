import { Button, Dialog, StateMessage, TextField } from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import type { AdminPlacePhotoV1 } from "@travelos/contracts/admin";

import { placePhotoThumbPath, searchAdminPlacePhotos } from "../api.js";
import { isAuthenticationRequired } from "../crm-shared.js";
import {
  MIN_QUERY_LENGTH,
  NO_RESULTS_MESSAGE,
  QUERY_TOO_SHORT_MESSAGE,
  importErrorMessage,
  lookupErrorMessage,
  safeHttps,
} from "./place-messages.js";

export const COMMONS_NOTICE =
  "Fotos do Wikimedia Commons com licença livre. O crédito ao autor é incluído na proposta.";

/**
 * "Procurar fotos livres": free pictures from Wikimedia Commons. Searches only on Enter or the button.
 * The chosen ones are imported one after the other into the quote as «Na proposta», with their credits.
 */
export function CommonsPhotosDialog({
  importPhoto,
  initialQuery,
  autoSearch = false,
  onClose,
  onImported,
  onAuthenticationRequired,
}: {
  /** Imports the Commons file with this title where the pictures go (a quote or a catalog item). */
  readonly importPhoto: (fileTitle: string) => Promise<unknown>;
  readonly initialQuery: string;
  /** Searches once when the dialog opens (used when the hotel name is already known). */
  readonly autoSearch?: boolean;
  readonly onClose: () => void;
  /** Called with how many pictures were imported, so the gallery can reload. */
  readonly onImported: (count: number) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [photos, setPhotos] = useState<readonly AdminPlacePhotoV1[] | null>(null);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const latest = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  const fail = (failure: unknown, text: (error: unknown) => string): void => {
    if (isAuthenticationRequired(failure)) onAuthenticationRequired();
    else setMessage(text(failure));
  };

  const run = async (text: string): Promise<void> => {
    if (text.length < MIN_QUERY_LENGTH) {
      setMessage(QUERY_TOO_SHORT_MESSAGE);
      return;
    }
    latest.current += 1;
    const mine = latest.current;
    setSearching(true);
    setMessage(null);
    try {
      const answer = await searchAdminPlacePhotos(text);
      if (mine !== latest.current) return;
      setPhotos(answer.photos);
      setPicked([]);
      if (answer.photos.length === 0) setMessage(NO_RESULTS_MESSAGE);
    } catch (failure) {
      if (mine !== latest.current) return;
      setPhotos(null);
      fail(failure, lookupErrorMessage);
    } finally {
      if (mine === latest.current) setSearching(false);
    }
  };

  useEffect(() => {
    queueMicrotask(() => root.current?.querySelector("input")?.focus());
    if (autoSearch) void run(initialQuery.trim());
    // Only once, when the dialog opens.
  }, []);

  const toggle = (title: string): void =>
    setPicked((list) =>
      list.includes(title) ? list.filter((entry) => entry !== title) : [...list, title],
    );

  const importPicked = async (): Promise<void> => {
    setImporting(true);
    setMessage(null);
    const remaining: string[] = [];
    let done = 0;
    let lastFailure: unknown = null;
    for (const title of picked) {
      try {
        await importPhoto(title);
        done += 1;
      } catch (failure) {
        if (isAuthenticationRequired(failure)) {
          onAuthenticationRequired();
          break;
        }
        lastFailure = failure;
        remaining.push(title);
      }
    }
    setImporting(false);
    if (done > 0) onImported(done);
    if (remaining.length === 0) {
      onClose();
      return;
    }
    setPicked(remaining);
    fail(lastFailure, importErrorMessage);
  };

  const count = picked.length;
  return (
    <Dialog
      open
      title="Procurar fotos livres"
      description={COMMONS_NOTICE}
      confirmLabel={
        count === 0
          ? "Importar fotos"
          : `Importar ${String(count)} ${count === 1 ? "foto" : "fotos"}`
      }
      confirmDisabled={count === 0}
      busy={importing}
      onClose={onClose}
      onConfirm={() => void importPicked()}
    >
      <div className="pl-body pl-body--wide" ref={root}>
        <form
          className="pl-search"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            void run(query.trim());
          }}
        >
          <TextField
            label="Local ou nome do hotel"
            type="search"
            value={query}
            maxLength={120}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" variant="primary" loading={searching}>
            Procurar
          </Button>
        </form>
        {message === null ? null : (
          <StateMessage
            tone={photos !== null && photos.length === 0 ? "neutral" : "error"}
            role="alert"
          >
            {message}
          </StateMessage>
        )}
        {photos === null || photos.length === 0 ? null : (
          <ul className="pl-photos" aria-label="Fotos encontradas">
            {photos.map((photo) => {
              const source = safeHttps(photo.sourceUrl);
              return (
                <li key={photo.fileTitle} className="pl-photo">
                  <label>
                    <input
                      type="checkbox"
                      checked={picked.includes(photo.fileTitle)}
                      onChange={() => toggle(photo.fileTitle)}
                    />
                    <img
                      src={placePhotoThumbPath(photo.fileTitle)}
                      alt={photo.fileTitle}
                      loading="lazy"
                    />
                    <span className="pl-photo__credit">
                      {photo.author ?? "Autor desconhecido"} · {photo.licence}
                    </span>
                  </label>
                  {source === null ? null : (
                    <a href={source} target="_blank" rel="noopener noreferrer">
                      Ver origem
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
