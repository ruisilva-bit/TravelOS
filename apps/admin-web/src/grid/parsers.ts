/**
 * Pure text parsers for grid cells. Money stays a decimal string (never a JS number) and dates stay
 * ISO "YYYY-MM-DD" strings, so nothing here can drift through floating point or time zones.
 */

const SPACES = /[\s\u00a0\u202f€$£]|EUR/giu;

/**
 * pt-PT decimal input to a canonical decimal string with exactly `fractionDigits` decimals.
 * "1.234,5" -> "1234.50"; "12,5" and "12.5" -> "12.50"; "1.234" -> "1234.00" (a dot followed by
 * exactly three digits is a thousands separator); "" -> ""; anything else (letters, negatives) -> null.
 */
export const parseDecimalInput = (text: string, fractionDigits = 2): string | null => {
  const cleaned = text.replace(SPACES, "");
  if (cleaned === "") return "";
  if (!/^\d[\d.,]*$|^[.,]\d+$/u.test(cleaned)) return null;
  let whole: string;
  let fraction = "";
  const comma = cleaned.lastIndexOf(",");
  if (comma !== -1) {
    whole = cleaned.slice(0, comma).replace(/\./gu, "");
    fraction = cleaned.slice(comma + 1);
    if (/[.,]/u.test(fraction)) return null;
  } else {
    const dots = cleaned.split(".");
    const last = dots[dots.length - 1] ?? "";
    if (
      dots.length > 2 ||
      (dots.length === 2 && last.length === 3 && dots[0] !== "" && dots[0] !== "0")
    ) {
      whole = dots.join("");
    } else {
      whole = dots[0] ?? "";
      fraction = dots.length === 2 ? last : "";
    }
  }
  if (!/^\d*$/u.test(whole) || !/^\d*$/u.test(fraction)) return null;
  if (whole === "" && fraction === "") return null;
  const kept = fraction.slice(0, fractionDigits).padEnd(fractionDigits, "0");
  let scaled = BigInt(`${whole === "" ? "0" : whole}${kept}`);
  if (fraction.length > fractionDigits && (fraction[fractionDigits] ?? "0") >= "5") scaled += 1n;
  const digits = scaled.toString().padStart(fractionDigits + 1, "0");
  return fractionDigits === 0
    ? digits
    : `${digits.slice(0, -fractionDigits)}.${digits.slice(-fractionDigits)}`;
};

/** Canonical decimal string ("1234.50") to what a person types in pt-PT ("1234,50"). */
export const decimalToEditable = (decimal: string): string => decimal.replace(".", ",");

const pad = (value: number): string => String(value).padStart(2, "0");

const isRealDate = (year: number, month: number, day: number): boolean => {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

const dayNumber = (iso: string): number => {
  const [year = 0, month = 1, day = 1] = iso.split("-").map(Number);
  return Math.round(Date.UTC(year, month - 1, day) / 86_400_000);
};

/**
 * Typed date to ISO. Accepts "2027-06-12", "12/06/2027", "12/06/27", "12/6" (also "-", "." and space
 * as separators). A missing year is completed from `reference` (the quote's start date): the first
 * year, from the reference year on, that does not put the date more than 30 days before it.
 * "" -> ""; an impossible date or unrecognised text -> null.
 */
export const parseDateInput = (
  text: string,
  reference: string | null,
  today: Date = new Date(),
): string | "" | null => {
  const value = text.trim();
  if (value === "") return "";
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(value);
  if (iso !== null) {
    const [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    return isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
  }
  const parts = /^(\d{1,2})[/.\-\s](\d{1,2})(?:[/.\-\s](\d{2}|\d{4}))?$/u.exec(value);
  if (parts === null) return null;
  const day = Number(parts[1]);
  const month = Number(parts[2]);
  if (parts[3] !== undefined) {
    const year = parts[3].length === 2 ? 2000 + Number(parts[3]) : Number(parts[3]);
    return isRealDate(year, month, day) ? `${year}-${pad(month)}-${pad(day)}` : null;
  }
  const anchor =
    reference !== null && /^\d{4}-\d{2}-\d{2}$/u.test(reference)
      ? reference
      : `${today.getFullYear()}-01-01`;
  const startYear = Number(anchor.slice(0, 4));
  for (const year of [startYear, startYear + 1]) {
    if (!isRealDate(year, month, day)) continue;
    const candidate = `${year}-${pad(month)}-${pad(day)}`;
    if (dayNumber(candidate) >= dayNumber(anchor) - 30) return candidate;
  }
  return null;
};

/** ISO date to the "dd/mm/yyyy" a person types and reads. */
export const isoToEditable = (iso: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(iso);
  return match === null ? iso : `${match[3]}/${match[2]}/${match[1]}`;
};

/** ISO date to the compact "dd/mm/yy" used inside a narrow cell. */
export const isoToShort = (iso: string): string => {
  const match = /^(\d{2})(\d{2})-(\d{2})-(\d{2})$/u.exec(iso);
  return match === null ? iso : `${match[4]}/${match[3]}/${match[2]}`;
};

/** Whole number text to a number, null when it is not one. */
export const parseIntegerInput = (text: string): number | "" | null => {
  const value = text.trim();
  if (value === "") return "";
  return /^\d{1,6}$/u.test(value) ? Number(value) : null;
};

export type Parsed = { readonly ok: true; readonly value: string } | { readonly ok: false };

/** Parses what was typed into a cell of this kind; `how` decides whether a PVP suggestion applies. */
export const parseCellText = (
  kind: string,
  text: string,
  how: string,
  options: {
    readonly fractionDigits: number;
    readonly suggestion: string | undefined;
    readonly min: number | undefined;
    readonly max: number | undefined;
    readonly reference: string | null;
  },
): Parsed => {
  const { fractionDigits, suggestion, min, max, reference } = options;
  if (kind === "money") {
    // The suggestion is only ever accepted by Enter or Tab, never by leaving the cell.
    if (text.trim() === "" && suggestion !== undefined && (how === "Enter" || how === "Tab"))
      return { ok: true, value: suggestion };
    const parsed = parseDecimalInput(text, fractionDigits);
    return parsed === null ? { ok: false } : { ok: true, value: parsed };
  }
  if (kind === "date") {
    const parsed = parseDateInput(text, reference);
    return parsed === null ? { ok: false } : { ok: true, value: parsed };
  }
  if (kind === "integer") {
    const parsed = parseIntegerInput(text);
    if (parsed === null) return { ok: false };
    if (
      parsed === ""
        ? min !== undefined
        : (min !== undefined && parsed < min) || (max !== undefined && parsed > max)
    )
      return { ok: false };
    return { ok: true, value: String(parsed) };
  }
  return { ok: true, value: text };
};
