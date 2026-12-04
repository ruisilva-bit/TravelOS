import { useCallback, useEffect, useRef, useState } from "react";

export const SUGGEST_DEBOUNCE_MS = 200;
export const SUGGEST_MIN_CHARS = 2;

/**
 * Debounced search for an autocomplete: nothing under `SUGGEST_MIN_CHARS` characters, one request
 * per pause in typing, and only the answer to the latest text is kept. Failures just close the list.
 */
export function useSuggestSearch<T>(fetcher: (text: string) => Promise<readonly T[]>) {
  const [items, setItems] = useState<readonly T[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef(0);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  const clear = useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    latest.current += 1;
    setItems([]);
  }, []);

  const onInput = useCallback(
    (text: string): void => {
      const query = text.trim();
      // The old list is for the old text: drop it now, the new one arrives after the pause.
      setItems([]);
      if (query.length < SUGGEST_MIN_CHARS) {
        clear();
        return;
      }
      if (timer.current !== null) clearTimeout(timer.current);
      const ticket = ++latest.current;
      timer.current = setTimeout(() => {
        fetchRef.current(query).then(
          (found) => {
            if (ticket === latest.current) setItems(found);
          },
          () => {
            if (ticket === latest.current) setItems([]);
          },
        );
      }, SUGGEST_DEBOUNCE_MS);
    },
    [clear],
  );

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      latest.current += 1;
    },
    [],
  );

  return { items, onInput, clear };
}
