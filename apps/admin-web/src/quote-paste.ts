import { decimalToMinor, inferQuoteLineCategory } from "./quote-format.js";
import type { QuoteCategory } from "./quote-format.js";
import { parseDateInput, parseDecimalInput } from "./grid/index.js";

/** Column order of a pasted block (for example copied from Excel), tab-separated. */
export const PASTE_COLUMNS = [
  "serviço",
  "fornecedor",
  "NET",
  "recomendado",
  "PVP",
  "início",
  "fim",
] as const;

/** A paste creates at most this many lines; the rest is ignored (with a notice). */
export const MAX_PASTED_LINES = 100;

export const pasteCapNotice = (ignored: number): string =>
  `Foram coladas as primeiras ${MAX_PASTED_LINES} linhas; ${ignored} ignoradas.`;

export const PASTE_HINT = `Cole várias linhas do Excel (colunas separadas por Tab: ${PASTE_COLUMNS.join(", ")}).`;

export interface PastedLine {
  readonly service: string;
  readonly category: QuoteCategory;
  readonly supplier: string | null;
  readonly netSupplierMinor: string;
  readonly recommendedMinor: string;
  readonly pvpMinor: string;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

/** True when pasted text is a block (several lines or several columns) rather than one typed phrase. */
export const looksLikeBlock = (text: string): boolean => /[\t\n]/u.test(text.trim());

/**
 * Turns pasted text into lines to create: one line per non-empty row; the category is inferred from
 * the service text; a first row that is a header ("Serviço") is skipped; unreadable money counts as
 * zero and an unreadable date is left empty (the person can fix the cell afterwards).
 */
export const parsePastedLines = (
  text: string,
  currency: string,
  reference: string | null,
): PastedLine[] => {
  const rows = text
    .split(/\r?\n/u)
    .map((row) => row.split("\t").map((cell) => cell.trim()))
    .filter((cells) => cells.some((cell) => cell !== ""));
  const first = rows[0]?.[0]
    ?.toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "");
  const body = first === "servico" ? rows.slice(1) : rows;
  const money = (cell: string | undefined): string => {
    const parsed = parseDecimalInput(cell ?? "", currency === "JPY" ? 0 : 2);
    return decimalToMinor(parsed === null || parsed === "" ? "0" : parsed, currency);
  };
  const date = (cell: string | undefined): string | null => {
    const parsed = parseDateInput(cell ?? "", reference);
    return parsed === null || parsed === "" ? null : parsed;
  };
  return body
    .filter((cells) => (cells[0] ?? "") !== "")
    .map((cells) => {
      const service = (cells[0] ?? "").slice(0, 200);
      const supplier = (cells[1] ?? "").slice(0, 200);
      const startDate = date(cells[5]);
      const endDate = date(cells[6]);
      return {
        service,
        category: inferQuoteLineCategory(service),
        supplier: supplier === "" ? null : supplier,
        netSupplierMinor: money(cells[2]),
        recommendedMinor: money(cells[3]),
        pvpMinor: money(cells[4]),
        startDate,
        endDate: startDate !== null && endDate !== null && endDate < startDate ? null : endDate,
      };
    });
};
