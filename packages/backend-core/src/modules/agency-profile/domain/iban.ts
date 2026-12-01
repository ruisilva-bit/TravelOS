// IBAN for the agency's deposit account. Stored compact (uppercase, no spaces). Validated with the ISO 13616
// rules: country shape, length 15-34, and the mod-97 check. Integer arithmetic only.

import { InputValidationError } from "../../trip-operations/application/trip-slice.js";

export const IBAN_MINIMUM_LENGTH = 15;
export const IBAN_MAXIMUM_LENGTH = 34;

/** Portugal: PT, two check digits and 21 digits (25 characters in total). */
const PORTUGUESE_IBAN = /^PT\d{23}$/u;
const IBAN_SHAPE = /^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/u;

/** Uppercase with every space removed, as customers and staff type it in groups of four. */
export const compactIban = (value: string): string => value.replace(/\s+/gu, "").toUpperCase();

/** ISO 13616 mod-97 check: move the first four characters to the end, letters become 10-35. */
const passesMod97 = (compact: string): boolean => {
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`;
  let remainder = 0;
  for (const character of rearranged) {
    const digits = /[A-Z]/u.test(character)
      ? String(character.charCodeAt(0) - "A".charCodeAt(0) + 10)
      : character;
    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
};

export const isValidCompactIban = (compact: string): boolean => {
  if (compact.length < IBAN_MINIMUM_LENGTH || compact.length > IBAN_MAXIMUM_LENGTH) return false;
  if (!IBAN_SHAPE.test(compact)) return false;
  if (compact.startsWith("PT") && !PORTUGUESE_IBAN.test(compact)) return false;
  return passesMod97(compact);
};

/** Null or blank means "no IBAN yet"; anything else must be a valid IBAN and comes back compact. */
export const validateAgencyIban = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new InputValidationError("Agency IBAN is invalid");
  const compact = compactIban(value);
  if (compact.length === 0) return null;
  if (!isValidCompactIban(compact)) throw new InputValidationError("Agency IBAN is invalid");
  return compact;
};

/** Printed form for customers: groups of four characters separated by spaces. */
export const formatIbanGroups = (compact: string): string =>
  compact.replace(/(.{4})(?=.)/gu, "$1 ");
