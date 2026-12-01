// Creates the trip for quotes that a customer accepted through the website. The worker records the acceptance
// but has no grants to create trips, so the admin API (which has them) sweeps the list and runs the same
// conversion as the staff "convert to trip" command and the LAN accept. A conversion that fails (missing
// dates, for example) rolls back alone, leaves the quote in Aceite and is counted; after the limit the quote
// is given up and the staff button remains. Only failure kinds are logged.

import { asOpaqueId } from "@travelos/backend-core";
import { sql } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { conversionErrorCode, convertQuoteToTrip } from "./quote-repository.js";

type DatabaseShape = Record<string, never>;

export const GATEWAY_CONVERSION_MAX_FAILURES = 5;
const SWEEP_BATCH = 20;

const TRANSIENT_SQLSTATES: readonly string[] = [
  "40001",
  "40P01",
  "55P03",
  "57P01",
  "57P02",
  "57P03",
  "53300",
];

/**
 * A failure that says nothing about the quote: a deadlock, a serialization failure, a lock timeout, a restart
 * or a dropped connection. These retry later without counting toward the give-up.
 */
export const isTransientConversionError = (error: unknown): boolean => {
  const code =
    typeof error === "object" && error !== null ? (error as { code?: unknown }).code : null;
  if (typeof code !== "string") return false;
  return (
    TRANSIENT_SQLSTATES.includes(code) ||
    code.startsWith("08") ||
    /^E(CONN|PIPE|TIMEDOUT|HOSTUNREACH|NOTFOUND)/u.test(code)
  );
};

export interface GatewayConversionSweep {
  /** One pass. Returns how many trips were created. Never throws. */
  readonly run: () => Promise<number>;
}

export const createGatewayConversionSweep = (
  persistence: PostgresPersistence<DatabaseShape>,
  log: (record: unknown) => void,
): GatewayConversionSweep => ({
  async run() {
    let created = 0;
    let pending: { agencyId: string; quoteId: string }[];
    try {
      pending = await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(
          context,
          async (database) =>
            (
              await sql<{ agencyId: string; quoteId: string }>`
              SELECT "agencyId"::text AS "agencyId", "quoteId"::text AS "quoteId"
                FROM integration.list_gateway_conversions(${SWEEP_BATCH}::integer)
            `.execute(database)
            ).rows,
        ),
      );
    } catch {
      log({ action: "gateway_conversion", outcome: "FAILED", errorCode: "LIST_FAILED" });
      return 0;
    }
    for (const item of pending) {
      try {
        const result = await persistence.transaction.runInTransaction(async (context) =>
          persistence.withTransactionContext(context, async (database) => {
            const converted = await convertQuoteToTrip(
              database,
              asOpaqueId(item.agencyId),
              asOpaqueId(item.quoteId),
            );
            if (converted.outcome !== "UPDATED") {
              throw new Error(`conversion ${converted.outcome}`);
            }
            await sql`SELECT integration.complete_gateway_conversion(${item.quoteId}::uuid)`.execute(
              database,
            );
            return converted;
          }),
        );
        if (result.created) created += 1;
        log({ action: "gateway_conversion", outcome: "CONVERTED" });
      } catch (error) {
        const transient = isTransientConversionError(error);
        const errorCode = transient ? "TRANSIENT" : conversionErrorCode(error);
        try {
          const gaveUp = await persistence.transaction.runInTransaction(async (context) =>
            persistence.withTransactionContext(context, async (database) => {
              const row = (
                await sql<{ gaveUp: boolean }>`
                  SELECT integration.fail_gateway_conversion(${item.quoteId}::uuid,
                    ${GATEWAY_CONVERSION_MAX_FAILURES}::integer,
                    ${isTransientConversionError(error)}::boolean) AS "gaveUp"
                `.execute(database)
              ).rows[0];
              return row?.gaveUp === true;
            }),
          );
          log({ action: "gateway_conversion", outcome: gaveUp ? "GAVE_UP" : "FAILED", errorCode });
        } catch {
          log({ action: "gateway_conversion", outcome: "FAILED", errorCode });
        }
      }
    }
    return created;
  },
});
