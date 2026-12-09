import { useRef, useState } from "react";

import { isAuthenticationRequired } from "../crm-shared.js";
import {
  MIN_QUERY_LENGTH,
  NO_RESULTS_MESSAGE,
  QUERY_TOO_SHORT_MESSAGE,
  importErrorMessage,
  lookupErrorMessage,
} from "./place-messages.js";

export interface PhotoSource<TPhoto, TKey extends string | number> {
  readonly keyOf: (photo: TPhoto) => TKey;
  readonly search: (query: string) => Promise<readonly TPhoto[]>;
  readonly importOne: (key: TKey) => Promise<unknown>;
  /** pt-PT text of a failed search; the default says the outside service did not answer. */
  readonly searchError?: (failure: unknown) => string;
  /** pt-PT text of a failed import; the default is importErrorMessage. */
  readonly importError?: (failure: unknown) => string;
}

/**
 * The state of one photo source in the picker: results, the chosen ones, and the two actions (search, import the
 * chosen ones one after the other). Each source keeps its own results when staff switch tabs.
 */
export function usePhotoPicker<TPhoto, TKey extends string | number>(
  source: PhotoSource<TPhoto, TKey>,
  callbacks: {
    readonly onImported: (count: number) => void;
    readonly onDone: () => void;
    readonly onAuthenticationRequired: () => void;
  },
) {
  const [photos, setPhotos] = useState<readonly TPhoto[] | null>(null);
  const [picked, setPicked] = useState<readonly TKey[]>([]);
  const [searching, setSearching] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const latest = useRef(0);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const fail = (failure: unknown, text: (error: unknown) => string): void => {
    if (isAuthenticationRequired(failure)) callbacksRef.current.onAuthenticationRequired();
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
      const found = await sourceRef.current.search(text);
      if (mine !== latest.current) return;
      setPhotos(found);
      setPicked([]);
      if (found.length === 0) setMessage(NO_RESULTS_MESSAGE);
    } catch (failure) {
      if (mine !== latest.current) return;
      setPhotos(null);
      fail(failure, sourceRef.current.searchError ?? lookupErrorMessage);
    } finally {
      if (mine === latest.current) setSearching(false);
    }
  };

  const toggle = (key: TKey): void =>
    setPicked((list) =>
      list.includes(key) ? list.filter((entry) => entry !== key) : [...list, key],
    );

  const importPicked = async (): Promise<void> => {
    setImporting(true);
    setMessage(null);
    const remaining: TKey[] = [];
    let done = 0;
    let lastFailure: unknown = null;
    for (const key of picked) {
      try {
        await sourceRef.current.importOne(key);
        done += 1;
      } catch (failure) {
        if (isAuthenticationRequired(failure)) {
          callbacksRef.current.onAuthenticationRequired();
          break;
        }
        lastFailure = failure;
        remaining.push(key);
      }
    }
    setImporting(false);
    if (done > 0) callbacksRef.current.onImported(done);
    if (remaining.length === 0) {
      callbacksRef.current.onDone();
      return;
    }
    setPicked(remaining);
    fail(lastFailure, sourceRef.current.importError ?? importErrorMessage);
  };

  return { photos, picked, searching, importing, message, run, toggle, importPicked };
}
