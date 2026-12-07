import { Button, Dialog, StateMessage, TextField } from "@travelos/design-system";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import type { AdminPlaceV1 } from "@travelos/contracts/admin";

import {
  createAdminCatalogItemFromPlace,
  getAdminPlaceDetails,
  searchAdminPlaces,
} from "../api.js";
import { isAuthenticationRequired } from "../crm-shared.js";
import {
  MIN_QUERY_LENGTH,
  NO_RESULTS_MESSAGE,
  QUERY_TOO_SHORT_MESSAGE,
  lookupErrorMessage,
  safeHttps,
  starsText,
} from "./place-messages.js";

export type HotelSearchMode = "catalog" | "line";

/** The place as a quote line gets it: the name, and the stars and address as description. */
export const lineTextOfPlace = (
  place: AdminPlaceV1,
): { readonly service: string; readonly description: string | null } => {
  const stars = place.stars === null ? null : `${String(place.stars)}★`;
  const parts = [stars, place.address ?? place.city].filter(
    (part): part is string => part !== null && part !== "",
  );
  return { service: place.name, description: parts.length === 0 ? null : parts.join(" · ") };
};

type Phase = { readonly kind: "search" } | { readonly kind: "used"; readonly place: AdminPlaceV1 };

/**
 * "Procurar hotel": a search of OpenStreetMap by name. Searches only on Enter or the button (never while typing).
 * In the catalog the result becomes a catalog item; inside a quote it can also fill the line.
 */
export function HotelSearchDialog({
  mode,
  initialQuery = "",
  onClose,
  onAuthenticationRequired,
  onCatalogAdded,
  onUseForLine,
  onFindPhotos,
}: {
  readonly mode: HotelSearchMode;
  readonly initialQuery?: string;
  readonly onClose: () => void;
  readonly onAuthenticationRequired: () => void;
  /** Called after a place became a catalog item. */
  readonly onCatalogAdded?: (place: AdminPlaceV1) => void;
  /** Quote mode: fills the line. */
  readonly onUseForLine?: (place: AdminPlaceV1) => void;
  /** Quote mode: the "Procurar fotos deste hotel" step that follows using a result. */
  readonly onFindPhotos?: (place: AdminPlaceV1) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [places, setPlaces] = useState<readonly AdminPlaceV1[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "search" });
  const latest = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  // The dialog puts focus on Cancel when it opens; the search field is where typing starts.
  useEffect(() => {
    queueMicrotask(() => root.current?.querySelector("input")?.focus());
  }, []);

  const fail = (failure: unknown): void => {
    if (isAuthenticationRequired(failure)) onAuthenticationRequired();
    else setMessage(lookupErrorMessage(failure));
  };

  const search = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const text = query.trim();
    if (text.length < MIN_QUERY_LENGTH) {
      setMessage(QUERY_TOO_SHORT_MESSAGE);
      return;
    }
    latest.current += 1;
    const mine = latest.current;
    setSearching(true);
    setMessage(null);
    setNotice(null);
    try {
      const answer = await searchAdminPlaces({ q: text, kind: "hotel" });
      if (mine !== latest.current) return;
      setPlaces(answer.places);
      setSelected(answer.places[0]?.osmId ?? null);
      if (answer.places.length === 0) setMessage(NO_RESULTS_MESSAGE);
    } catch (failure) {
      if (mine !== latest.current) return;
      setPlaces(null);
      fail(failure);
    } finally {
      if (mine === latest.current) setSearching(false);
    }
  };

  /** Adds the stars and website OpenStreetMap knows (search results have none); on any failure, as it is. */
  const withDetails = async (place: AdminPlaceV1): Promise<AdminPlaceV1> => {
    if (place.stars !== null && place.website !== null) return place;
    try {
      const details = await getAdminPlaceDetails(place.osmId);
      return {
        ...place,
        stars: place.stars ?? details.stars,
        website: place.website ?? details.website,
      };
    } catch (failure) {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      return place;
    }
  };

  const chosen = places?.find((place) => place.osmId === selected) ?? null;

  const addToCatalog = async (picked: AdminPlaceV1): Promise<boolean> => {
    setBusy(true);
    try {
      const place = await withDetails(picked);
      await createAdminCatalogItemFromPlace({
        osmId: place.osmId,
        name: place.name,
        category: "ACCOMMODATION",
        city: place.city,
        address: place.address,
        stars: place.stars,
        website: place.website,
        mapUrl: place.mapUrl,
      });
      onCatalogAdded?.(place);
      return true;
    } catch (failure) {
      fail(failure);
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (phase.kind === "used") {
    const place = phase.place;
    return (
      <Dialog
        open
        title="Linha atualizada"
        description={`A linha passou a «${place.name}». Pode procurar fotos livres deste hotel para a proposta.`}
        confirmLabel="Procurar fotos deste hotel"
        cancelLabel="Fechar"
        onClose={onClose}
        onConfirm={() => {
          onClose();
          onFindPhotos?.(place);
        }}
      />
    );
  }

  const catalogMode = mode === "catalog";
  return (
    <Dialog
      open
      title="Procurar hotel"
      description="Escreva o nome do hotel e, se quiser, a cidade (ex.: «Pestana Casino Park Funchal»)."
      confirmLabel={catalogMode ? "Adicionar ao catálogo" : "Usar nesta linha"}
      confirmDisabled={chosen === null}
      busy={busy}
      onClose={onClose}
      onConfirm={() => {
        if (chosen === null) return;
        if (catalogMode) {
          void addToCatalog(chosen).then((done) => done && onClose());
        } else {
          setBusy(true);
          void withDetails(chosen).then((place) => {
            setBusy(false);
            onUseForLine?.(place);
            setPhase({ kind: "used", place });
          });
        }
      }}
    >
      <div className="pl-body" ref={root}>
        <form className="pl-search" onSubmit={(event) => void search(event)}>
          <TextField
            label="Nome do hotel ou cidade"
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
            tone={places !== null && places.length === 0 ? "neutral" : "error"}
            role="alert"
          >
            {message}
          </StateMessage>
        )}
        {notice === null ? null : <StateMessage role="status">{notice}</StateMessage>}
        {places === null || places.length === 0 ? null : (
          <ul className="pl-results" role="radiogroup" aria-label="Resultados da pesquisa">
            {places.map((place) => {
              const href = safeHttps(place.mapUrl);
              return (
                <li key={place.osmId} className="pl-result">
                  <label>
                    <input
                      type="radio"
                      name="hotel-result"
                      checked={place.osmId === selected}
                      onChange={() => setSelected(place.osmId)}
                    />
                    <span className="pl-result__text">
                      <strong>{place.name}</strong>
                      {place.stars === null ? null : (
                        <span
                          className="pl-stars"
                          role="img"
                          aria-label={`${String(place.stars)} estrelas`}
                        >
                          {starsText(place.stars)}
                        </span>
                      )}
                      <span className="pl-result__meta">
                        {[place.address, place.city].filter((part) => part !== null).join(" · ")}
                      </span>
                    </span>
                  </label>
                  {href === null ? null : (
                    <a href={href} target="_blank" rel="noopener noreferrer">
                      Ver no mapa
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="pl-attribution">© colaboradores do OpenStreetMap</p>
        {catalogMode || chosen === null ? null : (
          <Button
            loading={busy}
            onClick={() =>
              void addToCatalog(chosen).then(
                (done) => done && setNotice(`«${chosen.name}» foi adicionado ao catálogo.`),
              )
            }
          >
            Adicionar ao catálogo
          </Button>
        )}
      </div>
    </Dialog>
  );
}
