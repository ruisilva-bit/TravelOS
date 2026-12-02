import type { FailureKind } from "./api.js";

/** What a customer reads when something goes wrong. Plain pt-PT, no codes. */
export const SEND_FAILED = "Não foi possível enviar, tente novamente.";

export const failureMessage = (kind: FailureKind): string => {
  switch (kind) {
    case "network":
    case "server":
      return SEND_FAILED;
    case "captcha":
      return "Não foi possível confirmar que é uma pessoa. Tente novamente.";
    case "refused":
      return "Já não é possível fazer isto com este link. Atualize a página ou contacte a agência.";
    case "rate_limited":
      return "Foram feitos demasiados pedidos. Tente novamente mais tarde.";
    case "too_many":
      return "Atingiu o limite de envios deste link. Contacte a agência.";
    case "file_too_large":
      return "O ficheiro é demasiado grande. O máximo é 10 MB por ficheiro.";
    case "token_upload_limit":
      return "Atingiu o limite total de 30 MB de ficheiros. Contacte a agência.";
    case "unsupported_type":
      return "Tipo de ficheiro não aceite. Envie PDF, JPG ou PNG.";
    case "empty_file":
      return "O ficheiro está vazio.";
    case "not_found":
      return "Esta ligação não existe, expirou ou foi revogada.";
    case "invalid":
      return "Verifique os dados indicados e tente novamente.";
  }
};
