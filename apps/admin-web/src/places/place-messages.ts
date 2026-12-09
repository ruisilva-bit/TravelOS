import { AdminApiError } from "../api.js";
import { crmErrorMessage } from "../crm-shared.js";

export const LOOKUP_UNAVAILABLE_MESSAGE =
  "O serviço de pesquisa não respondeu. Tente de novo daqui a pouco.";
export const PIXABAY_NOT_CONFIGURED_MESSAGE = "Pesquisa de fotos Pixabay não configurada.";
export const NO_RESULTS_MESSAGE = "Sem resultados. Experimente outro nome ou a cidade.";
export const QUERY_TOO_SHORT_MESSAGE = "Escreva pelo menos 3 letras para procurar.";
export const MIN_QUERY_LENGTH = 3;

/** pt-PT text of a failed search: the outside service being down is said plainly, never with its own words. */
export const lookupErrorMessage = (failure: unknown): string =>
  failure instanceof AdminApiError &&
  (failure.reason === "LOOKUP_UNAVAILABLE" || failure.code === "UNAVAILABLE")
    ? LOOKUP_UNAVAILABLE_MESSAGE
    : crmErrorMessage(failure);

/** Why one Commons picture could not be imported. */
export const importErrorMessage = (failure: unknown): string => {
  if (failure instanceof AdminApiError) {
    if (failure.reason === "COMMONS_NOT_IMPORTABLE")
      return "Esta foto não pode ser importada (licença não livre ou ficheiro inválido).";
    if (failure.reason === "PIXABAY_NOT_IMPORTABLE")
      return "Esta foto já não está disponível no Pixabay.";
    if (failure.reason === "PIXABAY_NOT_CONFIGURED") return PIXABAY_NOT_CONFIGURED_MESSAGE;
    if (failure.reason === "TOO_MANY_IMAGES" || failure.reason === "QUOTE_RULE")
      return "Limite de imagens por orçamento atingido.";
    if (failure.status === 413 || failure.status === 415)
      return "Esta foto não pôde ser importada (ficheiro demasiado grande ou de tipo não suportado).";
  }
  return lookupErrorMessage(failure);
};

/** "★★★★" for a hotel with stars, empty otherwise. */
export const starsText = (stars: number | null): string =>
  stars === null ? "" : "★".repeat(stars);

/** Only an https address becomes a link (the server already filters, this is the last check). */
export const safeHttps = (url: string | null): string | null =>
  url !== null && url.startsWith("https://") ? url : null;
