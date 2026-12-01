import { sql, type Kysely, type RawBuilder } from "kysely";

import {
  generateShareToken,
  type OpaqueId,
  type ShareTokenCryptoPort,
} from "@travelos/backend-core";

type DatabaseShape = Record<string, never>;

/**
 * A trip-documents link stays valid until 60 days after the trip ends, but at least 30 days and at most 365 days
 * from now (the table allows 366).
 */
export const tripDocsExpirySql = (
  agencyId: OpaqueId,
  tripId: OpaqueId,
): RawBuilder<Date> => sql<Date>`(
  SELECT LEAST(now() + make_interval(days => 365),
               GREATEST(now() + make_interval(days => 30), (trip."endDate" + 60)::timestamp AT TIME ZONE 'UTC'))
    FROM "trip_ops"."trip" AS trip
   WHERE trip."agencyId" = ${agencyId}::uuid AND trip.id = ${tripId}::uuid
)`;

/**
 * Inserts a new link to the trip's documents and returns the one-time token. Several active links per trip are
 * allowed (a link already sent keeps working while another is prepared).
 */
export const insertTripDocsLink = async (
  database: Kysely<DatabaseShape>,
  crypto: ShareTokenCryptoPort,
  agencyId: OpaqueId,
  tripId: OpaqueId,
  staffPrincipalId: string,
): Promise<{ readonly token: string }> => {
  const generated = generateShareToken(crypto);
  await sql`
    INSERT INTO "trip_ops"."trip_docs_link" ("agencyId", "tripId", "tokenHash", "createdByStaffPrincipalId", "expiresAt")
    VALUES (${agencyId}::uuid, ${tripId}::uuid, ${Buffer.from(generated.tokenHash)}, ${staffPrincipalId},
            ${tripDocsExpirySql(agencyId, tripId)})
  `.execute(database);
  return { token: generated.token };
};
