// Reads the customer totals out of the frozen proposal snapshot of the accepted version. The snapshot is what
// the customer accepted, so the deposit and balance in a ready message are the accepted figures.

import type { AcceptedQuoteAmounts } from "./ready-messages.js";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MINOR_UNITS = /^\d{1,18}$/u;

const moneyOf = (
  value: unknown,
): { readonly minorUnits: bigint; readonly currency: string; readonly scale: number } | null => {
  if (!isRecord(value)) return null;
  const { minorUnits, currency, scale } = value;
  if (
    typeof minorUnits !== "string" ||
    !MINOR_UNITS.test(minorUnits) ||
    typeof currency !== "string" ||
    typeof scale !== "number" ||
    !Number.isInteger(scale)
  ) {
    return null;
  }
  return { minorUnits: BigInt(minorUnits), currency, scale };
};

/** Null when the snapshot does not have the expected totals; the caller treats that as unreadable data. */
export const acceptedAmountsFromSnapshot = (payload: unknown): AcceptedQuoteAmounts | null => {
  if (!isRecord(payload) || !isRecord(payload["totals"])) return null;
  const totals = payload["totals"];
  const pvp = moneyOf(totals["pvpFinal"]);
  if (pvp === null) return null;
  // A deposit in another currency or scale cannot be compared with the total: treat it as unknown.
  const rawDeposit = moneyOf(totals["deposit"]);
  const deposit =
    rawDeposit !== null && rawDeposit.currency === pvp.currency && rawDeposit.scale === pvp.scale
      ? rawDeposit
      : null;
  const balanceDueDate =
    typeof totals["balanceDueDate"] === "string" ? totals["balanceDueDate"] : null;
  return {
    totalMinor: pvp.minorUnits,
    currency: pvp.currency,
    scale: pvp.scale,
    depositMinor: deposit?.minorUnits ?? null,
    balanceDueDate,
  };
};
