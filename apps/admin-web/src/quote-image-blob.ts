import { useEffect, useState } from "react";

import { adminQuoteImageContentUrl } from "./api.js";

/** The picture bytes of a same-origin URL through an authenticated fetch, as a blob URL revoked on unmount. */
export function useContentBlobUrl(contentUrl: string | null, version = ""): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    let created: string | null = null;
    setUrl(null);
    if (contentUrl === null) return undefined;
    fetch(contentUrl, { credentials: "same-origin", cache: "force-cache" })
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
  }, [contentUrl, version]);
  return url;
}

/** The picture of a quote. */
export function useImageBlobUrl(quoteId: string, imageId: string, version = ""): string | null {
  return useContentBlobUrl(
    imageId === "" ? null : adminQuoteImageContentUrl(quoteId, imageId),
    version,
  );
}
