import { Button, Dialog, StateMessage, Tabs, TextField } from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import type { AdminPixabayPhotoV1, AdminPlacePhotoV1 } from "@travelos/contracts/admin";

import {
  AdminApiError,
  placePhotoThumbPath,
  placePixabayThumbPath,
  searchAdminPixabayPhotos,
  searchAdminPlacePhotos,
} from "../api.js";
import {
  PIXABAY_NOT_CONFIGURED_MESSAGE,
  importErrorMessage,
  lookupErrorMessage,
  safeHttps,
} from "./place-messages.js";
import { usePhotoPicker } from "./use-photo-picker.js";

export const PIXABAY_NOTICE =
  "Fotos do Pixabay (licença Pixabay Content License). O crédito ao autor é incluído na proposta.";
export const COMMONS_NOTICE =
  "Fotos do Wikimedia Commons com licença livre. O crédito ao autor é incluído na proposta.";

type Tab = "pixabay" | "wikimedia";

const pixabayError = (failure: unknown): string | null =>
  failure instanceof AdminApiError && failure.reason === "PIXABAY_NOT_CONFIGURED"
    ? PIXABAY_NOT_CONFIGURED_MESSAGE
    : null;

/** A grid of found photos with a tick each: thumbnails come from this server, never from the outside host. */
function PhotoGrid<TPhoto, TKey extends string | number>({
  photos,
  keyOf,
  picked,
  onToggle,
  thumb,
  alt,
  credit,
  sourceUrl,
}: {
  readonly photos: readonly TPhoto[];
  readonly keyOf: (photo: TPhoto) => TKey;
  readonly picked: readonly TKey[];
  readonly onToggle: (key: TKey) => void;
  readonly thumb: (photo: TPhoto) => string;
  readonly alt: (photo: TPhoto) => string;
  readonly credit: (photo: TPhoto) => string;
  readonly sourceUrl: (photo: TPhoto) => string | null;
}) {
  return (
    <ul className="pl-photos" aria-label="Fotos encontradas">
      {photos.map((photo) => {
        const key = keyOf(photo);
        const source = safeHttps(sourceUrl(photo));
        return (
          <li key={key} className="pl-photo">
            <label>
              <input
                type="checkbox"
                checked={picked.includes(key)}
                onChange={() => onToggle(key)}
              />
              <img src={thumb(photo)} alt={alt(photo)} loading="lazy" />
              <span className="pl-photo__credit">{credit(photo)}</span>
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
  );
}

/**
 * "Procurar fotos livres": two free sources in two tabs, Pixabay (first) and Wikimedia Commons. Searches only on
 * Enter or the button. The chosen photos of the open tab are imported one after the other as «Na proposta» (or
 * into the catalog item), with their credits.
 */
export function PhotosDialog({
  importPixabay,
  importCommons,
  initialQuery,
  autoSearch = false,
  limitMessage,
  onClose,
  onImported,
  onAuthenticationRequired,
}: {
  /** Imports the Pixabay photo with this id where the pictures go (a quote or a catalog item). */
  readonly importPixabay: (pixabayId: number) => Promise<unknown>;
  /** Imports the Commons file with this title where the pictures go. */
  readonly importCommons: (fileTitle: string) => Promise<unknown>;
  readonly initialQuery: string;
  /** Searches once when the dialog opens (used when the hotel name is already known). */
  readonly autoSearch?: boolean;
  /** Said when the destination is full (a quote and a catalog item have different limits). */
  readonly limitMessage?: string;
  readonly onClose: () => void;
  /** Called with how many pictures were imported, so the gallery can reload. */
  readonly onImported: (count: number) => void;
  readonly onAuthenticationRequired: () => void;
}) {
  const [tab, setTab] = useState<Tab>("pixabay");
  const [query, setQuery] = useState(initialQuery);
  const root = useRef<HTMLDivElement>(null);
  const importError = (failure: unknown): string =>
    limitMessage !== undefined &&
    failure instanceof AdminApiError &&
    failure.reason === "TOO_MANY_IMAGES"
      ? limitMessage
      : importErrorMessage(failure);
  const callbacks = { onImported, onDone: onClose, onAuthenticationRequired };
  const pixabay = usePhotoPicker<AdminPixabayPhotoV1, number>(
    {
      keyOf: (photo) => photo.id,
      search: async (text) => (await searchAdminPixabayPhotos(text)).photos,
      importOne: importPixabay,
      importError,
      searchError: (failure) => pixabayError(failure) ?? lookupErrorMessage(failure),
    },
    callbacks,
  );
  const commons = usePhotoPicker<AdminPlacePhotoV1, string>(
    {
      keyOf: (photo) => photo.fileTitle,
      search: async (text) => (await searchAdminPlacePhotos(text)).photos,
      importOne: importCommons,
      importError,
    },
    callbacks,
  );
  const active = tab === "pixabay" ? pixabay : commons;

  useEffect(() => {
    queueMicrotask(() => root.current?.querySelector("input")?.focus());
    if (autoSearch) void pixabay.run(initialQuery.trim());
    // Only once, when the dialog opens.
  }, []);

  const count = active.picked.length;
  const form = (
    <form
      className="pl-search"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void active.run(query.trim());
      }}
    >
      <TextField
        label="Local ou nome do hotel"
        type="search"
        value={query}
        maxLength={100}
        onChange={(event) => setQuery(event.target.value)}
      />
      <Button type="submit" variant="primary" loading={active.searching}>
        Procurar
      </Button>
    </form>
  );
  const notice =
    active.message === null ? null : (
      <StateMessage
        tone={active.photos !== null && active.photos.length === 0 ? "neutral" : "error"}
        role="alert"
      >
        {active.message}
      </StateMessage>
    );

  return (
    <Dialog
      open
      title="Procurar fotos livres"
      description={tab === "pixabay" ? PIXABAY_NOTICE : COMMONS_NOTICE}
      confirmLabel={
        count === 0
          ? "Importar fotos"
          : `Importar ${String(count)} ${count === 1 ? "foto" : "fotos"}`
      }
      confirmDisabled={count === 0}
      busy={pixabay.importing || commons.importing}
      onClose={onClose}
      onConfirm={() => void active.importPicked()}
    >
      <div className="pl-body pl-body--wide" ref={root}>
        <Tabs
          label="Origem das fotos"
          value={tab}
          onValueChange={(id) => setTab(id as Tab)}
          tabs={[
            {
              id: "pixabay",
              label: "Pixabay",
              panel: (
                <>
                  {form}
                  {notice}
                  {pixabay.photos === null || pixabay.photos.length === 0 ? null : (
                    <PhotoGrid
                      photos={pixabay.photos}
                      keyOf={(photo) => photo.id}
                      picked={pixabay.picked}
                      onToggle={pixabay.toggle}
                      thumb={(photo) => placePixabayThumbPath(photo.id)}
                      alt={(photo) => photo.tags || `Foto ${String(photo.id)}`}
                      credit={(photo) => `Foto: ${photo.author ?? "autor desconhecido"} · Pixabay`}
                      sourceUrl={(photo) => photo.pageUrl}
                    />
                  )}
                </>
              ),
            },
            {
              id: "wikimedia",
              label: "Wikimedia",
              panel: (
                <>
                  {form}
                  {notice}
                  {commons.photos === null || commons.photos.length === 0 ? null : (
                    <PhotoGrid
                      photos={commons.photos}
                      keyOf={(photo) => photo.fileTitle}
                      picked={commons.picked}
                      onToggle={commons.toggle}
                      thumb={(photo) => placePhotoThumbPath(photo.fileTitle)}
                      alt={(photo) => photo.fileTitle}
                      credit={(photo) =>
                        `${photo.author ?? "Autor desconhecido"} · ${photo.licence}`
                      }
                      sourceUrl={(photo) => photo.sourceUrl}
                    />
                  )}
                </>
              ),
            },
          ]}
        />
      </div>
    </Dialog>
  );
}
