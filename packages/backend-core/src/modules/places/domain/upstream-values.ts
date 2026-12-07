// Shared readers for upstream answers (OpenStreetMap and Wikimedia Commons): a query may hold no control
// characters, text is trimmed and cut, and only an https address without user details survives. No I/O here.

/** True for any control character (C0 range and DEL): such text is never sent upstream. */
export const hasControlCharacter = (value: string): boolean =>
  [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f;
  });

export const isNonEmptyObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const text = (value: unknown, maximum: number): string | null => {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/gu, " ").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, maximum);
};

const HTTPS_URL_PATTERN =
  /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?(?:[/?#][^\s<>"]*)?$/iu;

/** Only an https address without user details survives; anything else (http, javascript:, junk) becomes null. */
export const httpsUrlOrNull = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 1000) return null;
  const trimmed = value.trim();
  return HTTPS_URL_PATTERN.test(trimmed) ? trimmed : null;
};

/** Plain text from an HTML fragment (Commons metadata): tags removed, the common entities decoded. */
export const stripHtml = (value: unknown, maximum = 200): string | null => {
  if (typeof value !== "string") return null;
  const plain = value
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/gu, " ")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#0*39;|&apos;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ")
    .trim();
  return plain.length === 0 ? null : plain.slice(0, maximum);
};

export const within = (value: string | null, maximum: number): boolean =>
  value === null || value.length <= maximum;
