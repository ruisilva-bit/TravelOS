import {
  ACCEPTANCE_MESSAGE_PERMISSIONS,
  TRIP_DOCS_MESSAGE_PERMISSIONS,
  asOpaqueId,
  generateShareToken,
  ReadyMessageConflictError,
  type OpaqueId,
  type ReadyMessageRepository,
  type ReadyMessageSource,
  type ShareTokenCryptoPort,
  type StaffAuthorizationOperationProof,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { assertStaffAuthorizationInTransaction } from "../trip-operations/operational-slice-repository.js";
import { MAX_ACTIVE_LINKS, insertTripDocsLink } from "../documents/trip-docs-links.js";
import { createUuidV7 } from "../uuidv7.js";

type DatabaseShape = Record<string, never>;

interface LeadSourceRow {
  readonly email: string | null;
  readonly phone: string | null;
  readonly primaryGivenName: string | null;
}

interface AgencyRow {
  readonly displayName: string;
  readonly iban: string | null;
  readonly paymentInstructions: string | null;
}

const readSource = async (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
  leadId: OpaqueId,
): Promise<ReadyMessageSource | null> => {
  // The Lead must belong to the Agency. A Lead without a linked customer gives null contact fields.
  const lead = (
    await sql<LeadSourceRow & { readonly leadId: string }>`
      SELECT lead."id"::text AS "leadId",
             customer."email", customer."phone",
             primary_person."givenName" AS "primaryGivenName"
        FROM "sales"."lead" AS lead
        LEFT JOIN "crm"."customer" AS customer
          ON customer."id" = COALESCE(lead."customerId", lead."qualifiedCustomerId")
         AND customer."agencyId" = lead."agencyId"
        LEFT JOIN "crm"."customer_person" AS link
          ON link."customerId" = customer."id" AND link."agencyId" = customer."agencyId" AND link."isPrimary"
        LEFT JOIN "crm"."person" AS primary_person
          ON primary_person."id" = link."personId" AND primary_person."agencyId" = link."agencyId"
       WHERE lead."agencyId" = ${agencyId}::uuid AND lead."id" = ${leadId}::uuid
    `.execute(database)
  ).rows[0];
  if (lead === undefined) return null;

  const agency = (
    await sql<AgencyRow>`
      SELECT agency."displayName", agency."iban", agency."paymentInstructions"
        FROM "organization"."agency" AS agency
       WHERE agency."id" = ${agencyId}::uuid
    `.execute(database)
  ).rows[0];
  if (agency === undefined) throw new Error("Agency not found for ready message");

  // The newest accepted version of any quote of this Lead: the frozen snapshot the customer accepted.
  const accepted = (
    await sql<{ readonly payload: unknown }>`
      SELECT version."canonicalPayload" AS payload
        FROM "sales"."quote_acceptance" AS acceptance
        JOIN "sales"."quote_version" AS version
          ON version.id = acceptance."versionId" AND version."agencyId" = acceptance."agencyId"
        JOIN "sales"."quote" AS quote
          ON quote.id = version."quoteId" AND quote."agencyId" = version."agencyId"
       WHERE acceptance."agencyId" = ${agencyId}::uuid AND quote."leadId" = ${leadId}::uuid
       ORDER BY acceptance."acceptedAt" DESC
       LIMIT 1
    `.execute(database)
  ).rows[0];

  return {
    agency: {
      displayName: agency.displayName,
      iban: agency.iban,
      paymentInstructions: agency.paymentInstructions,
    },
    customerFirstName: lead.primaryGivenName,
    customer: { email: lead.email, phone: lead.phone },
    acceptedSnapshot: accepted === undefined ? null : accepted.payload,
  };
};

export interface ReadyMessageRepositoryOptions {
  readonly shareTokens: ShareTokenCryptoPort;
  /** LAN origin of the admin host: `<origin>/v/<token>` is the proposal page staff can always open. */
  readonly lanBaseUrl: string;
  /** Website origin when the gateway is on and its credential loads: `<origin>/p/#<token>`. */
  readonly gatewayPublicBaseUrl?: string;
}

/** Days a link minted for a message stays valid; the trip end date + 30 days is the floor when it is later. */
const ACCEPTANCE_LINK_DAYS = 90;
/** Hard cap of any link lifetime, the same bound as quote_share_link_expiry_check (migration 0015). */
const ACCEPTANCE_LINK_MAX_DAYS = 1100;

/**
 * Reads for the ready messages, inside the caller's permissions. Raw share tokens are never stored, so a link
 * that has to appear in a message is minted when the message is prepared (and is shown only there).
 */
export const createPostgresReadyMessageRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
  options: ReadyMessageRepositoryOptions,
): ReadyMessageRepository => ({
  async readSource(agencyId, leadId, authorization: StaffAuthorizationOperationProof, permissions) {
    return persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(database, authorization, agencyId, permissions);
        return readSource(database, agencyId, leadId);
      }),
    );
  },

  async mintAcceptanceLink(agencyId, leadId, authorization: StaffAuthorizationOperationProof) {
    return persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(
          database,
          authorization,
          agencyId,
          ACCEPTANCE_MESSAGE_PERMISSIONS,
        );
        // The newest accepted version of the Lead: customers follow the link to the accepted proposal.
        const accepted = (
          await sql<{ readonly quoteId: string; readonly versionId: string }>`
            SELECT quote.id::text AS "quoteId", version.id::text AS "versionId"
              FROM "sales"."quote_acceptance" AS acceptance
              JOIN "sales"."quote_version" AS version
                ON version.id = acceptance."versionId" AND version."agencyId" = acceptance."agencyId"
              JOIN "sales"."quote" AS quote
                ON quote.id = version."quoteId" AND quote."agencyId" = version."agencyId"
             WHERE acceptance."agencyId" = ${agencyId}::uuid AND quote."leadId" = ${leadId}::uuid
             ORDER BY acceptance."acceptedAt" DESC
             LIMIT 1
          `.execute(database)
        ).rows[0];
        if (accepted === undefined) return null;
        const generated = generateShareToken(options.shareTokens);
        const shareLinkId = createUuidV7();
        // At most MAX_ACTIVE_LINKS active links per quote; staff revoke old ones, nothing is revoked automatically.
        const active = (
          await sql<{ readonly n: number }>`
            SELECT count(*)::integer AS n FROM "sales"."quote_share_link"
             WHERE "agencyId" = ${agencyId}::uuid AND "quoteId" = ${accepted.quoteId}::uuid
               AND "revokedAt" IS NULL AND "expiresAt" > now()
          `.execute(database)
        ).rows[0]?.n;
        if (Number(active ?? 0) >= MAX_ACTIVE_LINKS)
          throw new ReadyMessageConflictError("TOO_MANY_LINKS");
        await sql`
          INSERT INTO "sales"."quote_share_link" ("shareLinkId", "agencyId", "quoteId", "versionId", "tokenHash",
            "createdByStaffPrincipalId", "idempotencyKey", "expiresAt")
          VALUES (${shareLinkId}::uuid, ${agencyId}::uuid, ${accepted.quoteId}::uuid, ${accepted.versionId}::uuid,
            ${Buffer.from(generated.tokenHash)}, ${authorization.session.staffPrincipalId}, ${shareLinkId},
            LEAST(GREATEST(now() + make_interval(days => ${ACCEPTANCE_LINK_DAYS}),
                           ((SELECT quote."endDate" FROM "sales"."quote" AS quote
                              WHERE quote."id" = ${accepted.quoteId}::uuid) + 30)::timestamp AT TIME ZONE 'UTC'),
                  now() + make_interval(days => ${ACCEPTANCE_LINK_MAX_DAYS})))
        `.execute(database);
        return options.gatewayPublicBaseUrl === undefined
          ? `${options.lanBaseUrl}/v/${generated.token}`
          : `${options.gatewayPublicBaseUrl}/p/#${generated.token}`;
      }),
    );
  },

  async readTripDocsUrl(agencyId, leadId, authorization: StaffAuthorizationOperationProof) {
    return persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(
          database,
          authorization,
          agencyId,
          TRIP_DOCS_MESSAGE_PERMISSIONS,
        );
        // Documents are only served by the website: without the gateway there is no page to link to.
        if (options.gatewayPublicBaseUrl === undefined) return null;
        const trip = (
          await sql<{ readonly tripId: string }>`
            SELECT DISTINCT quote."convertedTripId"::text AS "tripId"
              FROM "sales"."quote" AS quote
              JOIN "trip_ops"."trip_docs_link" AS link
                ON link."tripId" = quote."convertedTripId" AND link."agencyId" = quote."agencyId"
             WHERE quote."agencyId" = ${agencyId}::uuid AND quote."leadId" = ${leadId}::uuid
               AND link."revokedAt" IS NULL AND link."expiresAt" > now()
          `.execute(database)
        ).rows[0];
        if (trip === undefined) return null;
        const created = await insertTripDocsLink(
          database,
          options.shareTokens,
          agencyId,
          asOpaqueId(trip.tripId),
          authorization.session.staffPrincipalId,
          () => new ReadyMessageConflictError("TOO_MANY_LINKS"),
        );
        return `${options.gatewayPublicBaseUrl}/p/#${created.token}`;
      }),
    );
  },
});
