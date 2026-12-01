// Pure rules for website requests: phone and name normalization, and the customer matching rule of the
// intake pipeline (spec section 4). No I/O here; the candidate rows come from job_runtime.find_intake_candidates.

/** Calling code added to a national number that has no prefix, by default country. */
const CALLING_CODES: Readonly<Record<string, string>> = { PT: "351" };

const PHONE_SEPARATORS = /[\s()\-.]/gu;
const DIGITS_WITH_OPTIONAL_PLUS = /^\+?\d+$/u;
const PORTUGUESE_NATIONAL_NUMBER = /^[239]\d{8}$/u;
const E164 = /^\+\d{8,15}$/u;

/**
 * Normalizes a phone number to E.164. Digits, spaces, dashes, parentheses and dots are allowed. A leading
 * 00 becomes +, an existing + is kept, and a number with no prefix that looks like a nine-digit Portuguese
 * number (starting 2, 3 or 9) gets +351. Anything else, or a result that is not + and 8 to 15 digits, is null.
 */
export const normalizePhone = (raw: string, defaultCountry = "PT"): string | null => {
  const stripped = raw.replace(PHONE_SEPARATORS, "");
  if (!DIGITS_WITH_OPTIONAL_PLUS.test(stripped)) return null;

  let candidate: string;
  if (stripped.startsWith("+")) {
    candidate = stripped;
  } else if (stripped.startsWith("00")) {
    candidate = `+${stripped.slice(2)}`;
  } else {
    const callingCode = CALLING_CODES[defaultCountry];
    if (callingCode === undefined || !PORTUGUESE_NATIONAL_NUMBER.test(stripped)) return null;
    candidate = `+${callingCode}${stripped}`;
  }
  return E164.test(candidate) ? candidate : null;
};

const normalizeEmail = (value: string | null): string | null => {
  if (value === null) return null;
  const email = value.trim().toLowerCase();
  return email === "" ? null : email;
};

/** Accent-free, case-insensitive, single-spaced form of a name, for comparing surnames. */
export const normalizeName = (value: string): string =>
  value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim().replace(/\s+/gu, " ");

/** One person who is a candidate for the match: a person whose email or phone is close to the request. */
export interface MatchPerson {
  readonly customerId: string;
  readonly personId: string;
  readonly surname: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimaryContact: boolean;
  /** ISO timestamp of the customer's creation; the most recent customer wins among several links. */
  readonly customerCreatedAt: string;
}

export interface MatchCandidate {
  readonly email?: string | null | undefined;
  /** E.164 when known; it is normalized again here, which is a no-op for E.164. */
  readonly phone?: string | null | undefined;
  readonly surname: string;
}

export type CustomerMatch =
  | { readonly kind: "LINK"; readonly customerId: string }
  | { readonly kind: "NEW"; readonly duplicateOf: readonly string[] };

/**
 * Links only when the email or the phone is exact AND the surname matches (accents and case ignored) a
 * person who is the primary contact of a customer. Otherwise a new customer is created; every customer
 * whose person shares the email or phone is listed as a possible duplicate. Nothing matches a name alone.
 */
export const matchCustomer = (
  candidate: MatchCandidate,
  people: readonly MatchPerson[],
): CustomerMatch => {
  const email = normalizeEmail(candidate.email ?? null);
  const phone =
    candidate.phone === undefined || candidate.phone === null
      ? null
      : normalizePhone(candidate.phone);
  const surname = normalizeName(candidate.surname);

  const contactMatches = people.filter((person) => {
    if (email !== null && normalizeEmail(person.email) === email) return true;
    return phone !== null && person.phone !== null && normalizePhone(person.phone) === phone;
  });

  const linkable = contactMatches
    .filter((person) => person.isPrimaryContact && normalizeName(person.surname) === surname)
    .toSorted(
      (left, right) =>
        Date.parse(right.customerCreatedAt) - Date.parse(left.customerCreatedAt) ||
        left.customerId.localeCompare(right.customerId),
    );
  const [best] = linkable;
  if (surname !== "" && best !== undefined) {
    return { kind: "LINK", customerId: best.customerId };
  }

  const duplicateOf = [...new Set(contactMatches.map((person) => person.customerId))].toSorted();
  return { kind: "NEW", duplicateOf };
};
