import type { FormDraftV1 } from "@travelos/contracts/admin";
import { renderFormPreview } from "@travelos/form-widget";
import { useEffect, useRef } from "react";

/** The real widget renderer, redrawn whenever the draft changes. What staff see is what visitors get. */
export function FormPreview({ draft }: { readonly draft: FormDraftV1 }) {
  const host = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (host.current === null) return;
    const rendered = renderFormPreview(host.current, draft);
    return () => rendered.destroy();
  }, [draft]);
  return (
    <section className="fb-preview" aria-labelledby="fb-preview-title">
      <h2 id="fb-preview-title" className="fb-preview__title">
        Pré-visualização
      </h2>
      <div className="fb-preview__frame" ref={host} />
    </section>
  );
}
