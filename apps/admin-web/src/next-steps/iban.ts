/** Compact form: spaces removed, upper case. */
export const compactIban = (value: string): string => value.replace(/\s+/gu, "").toUpperCase();

/**
 * Client-side check, mirrors the first rule of the server: a Portuguese IBAN has 25 characters.
 * Everything else (checksum, other countries) is judged by the server and its answer is shown.
 */
export const ibanProblem = (value: string): string | null => {
  const iban = compactIban(value);
  if (iban === "") return null;
  if (!/^[A-Z0-9]+$/u.test(iban)) return "O IBAN só pode ter letras e números.";
  if (iban.startsWith("PT") && iban.length !== 25) {
    return "Um IBAN português tem 25 caracteres (PT50 mais 21 dígitos).";
  }
  return null;
};
