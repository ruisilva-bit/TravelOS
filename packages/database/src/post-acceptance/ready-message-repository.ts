import {
  READY_MESSAGE_PERMISSIONS,
  type OpaqueId,
  type ReadyMessageRepository,
  type ReadyMessageSource,
  type StaffAuthorizationOperationProof,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { assertStaffAuthorizationInTransaction } from "../trip-operations/operational-slice-repository.js";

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

/**
 * Reads for the ready messages, inside the caller's permissions. Trip documents are not published yet
 * (Task 10b), so no documents link exists and the trip-docs message answers 409 until it does.
 */
export const createPostgresReadyMessageRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): ReadyMessageRepository => ({
  async readSource(agencyId, leadId, authorization: StaffAuthorizationOperationProof) {
    return persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(
          database,
          authorization,
          agencyId,
          READY_MESSAGE_PERMISSIONS,
        );
        return readSource(database, agencyId, leadId);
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
          READY_MESSAGE_PERMISSIONS,
        );
        // TODO(Task 10b): return the published trip documents link for this Lead.
        return null;
      }),
    );
  },
});
