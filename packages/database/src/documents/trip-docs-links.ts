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

/** At most this many active links per trip (and per accepted quote). Links are never revoked automatically. */
export const MAX_ACTIVE_LINKS = 10;

/**
 * Inserts a link (hash only) and returns its expiry. A trip that already has MAX_ACTIVE_LINKS active links
 * refuses another (TOO_MANY_LINKS): staff revoke old ones; nothing is revoked behind their back.
 */
export const insertTripDocsLinkHash = async (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
  tripId: OpaqueId,
  tokenHash: Uint8Array,
  staffPrincipalId: string,
  onTooMany: () => Error,
): Promise<Date> => {
  const active = (
    await sql<{ readonly n: number }>`
      SELECT count(*)::integer AS n FROM "trip_ops"."trip_docs_link"
       WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid
         AND "revokedAt" IS NULL AND "expiresAt" > now()
    `.execute(database)
  ).rows[0]?.n;
  if (Number(active ?? 0) >= MAX_ACTIVE_LINKS) throw onTooMany();
  const row = (
    await sql<{ readonly expiresAt: Date }>`
      INSERT INTO "trip_ops"."trip_docs_link" ("agencyId", "tripId", "tokenHash", "createdByStaffPrincipalId", "expiresAt")
      VALUES (${agencyId}::uuid, ${tripId}::uuid, ${Buffer.from(tokenHash)}, ${staffPrincipalId},
              ${tripDocsExpirySql(agencyId, tripId)})
      RETURNING "expiresAt"
    `.execute(database)
  ).rows[0];
  if (row === undefined) throw new Error("Trip documents link insert returned no row");
  return new Date(row.expiresAt);
};

/** Mints a new link and returns the one-time token. */
export const insertTripDocsLink = async (
  database: Kysely<DatabaseShape>,
  crypto: ShareTokenCryptoPort,
  agencyId: OpaqueId,
  tripId: OpaqueId,
  staffPrincipalId: string,
  onTooMany: () => Error,
): Promise<{ readonly token: string }> => {
  const generated = generateShareToken(crypto);
  await insertTripDocsLinkHash(
    database,
    agencyId,
    tripId,
    generated.tokenHash,
    staffPrincipalId,
    onTooMany,
  );
  return { token: generated.token };
};
