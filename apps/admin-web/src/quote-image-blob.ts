import { useEffect, useState } from "react";

import { adminQuoteImageContentUrl } from "./api.js";

/** The picture bytes through an authenticated fetch, as a blob URL that is revoked on unmount. */
export function useImageBlobUrl(quoteId: string, imageId: string, version = ""): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    setUrl(null);
    fetch(adminQuoteImageContentUrl(quoteId, imageId), {
      credentials: "same-origin",
      cache: "force-cache",
    })
      .then(async (response) => (response.ok ? response.blob() : null))
      .then((blob) => {
        if (blob === null || cancelled) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (created !== null) URL.revokeObjectURL(created);
    };
  }, [quoteId, imageId, version]);
  return url;
}
