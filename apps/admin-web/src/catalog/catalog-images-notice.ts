export interface CatalogImagesNotice {
  readonly text: string;
  readonly tone: "success" | "danger";
}

/** pt-PT toasts after the pictures of a catalog item were copied into the proposal. */
export const catalogImagesNotices = (
  added: number,
  skipped: number,
  unavailable = false,
): CatalogImagesNotice[] => {
  // Not the 60 cap: the pictures could not be read or stored at all.
  if (unavailable) {
    return [{ text: "Não foi possível copiar as imagens do catálogo.", tone: "danger" }];
  }
  const notices: CatalogImagesNotice[] = [];
  if (added > 0) {
    notices.push({
      text:
        added === 1
          ? "1 imagem do catálogo adicionada à proposta."
          : `${String(added)} imagens do catálogo adicionadas à proposta.`,
      tone: "success",
    });
  }
  if (skipped > 0) {
    notices.push({
      text:
        skipped === 1
          ? "1 imagem do catálogo não foi adicionada: o orçamento já tem o máximo de 60 imagens."
          : `${String(skipped)} imagens do catálogo não foram adicionadas: o orçamento já tem o máximo de 60 imagens.`,
      tone: "danger",
    });
  }
  return notices;
};
