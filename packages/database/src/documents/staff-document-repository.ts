import {
  DOCUMENT_PERMISSION_REQUIREMENTS,
  TRIP_DOCUMENTS_MAX_PER_TRIP,
  TripDocumentError,
  asOpaqueId,
  type DocumentMeta,
  type LeadTravellers,
  type OpaqueId,
  type StaffDocumentRepository,
  type StoredDocument,
  type TravellerView,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import { tripDocsExpirySql } from "./trip-docs-links.js";
import { createTransactionalPipelinePort } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { assertStaffAuthorizationInTransaction } from "../trip-operations/operational-slice-repository.js";

type DatabaseShape = Record<string, never>;

interface DocumentRow {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly uploadedAt: Date;
}

const metaOf = (row: DocumentRow): DocumentMeta => ({
  id: asOpaqueId(row.id),
  filename: row.filename,
  mime: row.mime,
  sizeBytes: Number(row.sizeBytes),
  uploadedAt: new Date(row.uploadedAt).toISOString(),
});

interface FileRow extends DocumentRow {
  readonly storagePath: string;
  readonly encryptionIv: Buffer;
  readonly authTag: Buffer;
  readonly sha256: string;
}

const storedOf = (row: FileRow): StoredDocument => ({
  ...metaOf(row),
  file: {
    storagePath: row.storagePath,
    encryptionIv: new Uint8Array(row.encryptionIv),
    authTag: new Uint8Array(row.authTag),
    sha256: row.sha256,
    sizeBytes: Number(row.sizeBytes),
  },
});

export const createPostgresStaffDocumentRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): StaffDocumentRepository => {
  const inTransaction = <Result>(
    agencyId: OpaqueId,
    authorization: Parameters<typeof assertStaffAuthorizationInTransaction>[1],
    permissions: Parameters<typeof assertStaffAuthorizationInTransaction>[3],
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(database, authorization, agencyId, permissions);
        return work(database);
      }),
    );

  const tripExists = async (
    database: Kysely<DatabaseShape>,
    agencyId: OpaqueId,
    tripId: OpaqueId,
  ): Promise<boolean> =>
    (
      await sql`
        SELECT 1 FROM "trip_ops"."trip" WHERE "agencyId" = ${agencyId}::uuid AND id = ${tripId}::uuid
      `.execute(database)
    ).rows.length > 0;

  return {
    readLeadTravellers: (agencyId, leadId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRAVELLERS_READ,
        async (database): Promise<LeadTravellers | null> => {
          const lead = (
            await sql<{ readonly id: string }>`
              SELECT id::text AS id FROM "sales"."lead"
               WHERE "agencyId" = ${agencyId}::uuid AND id = ${leadId}::uuid
            `.execute(database)
          ).rows[0];
          if (lead === undefined) return null;
          const travellers = (
            await sql<{
              readonly index: number;
              readonly personId: string;
              readonly givenName: string;
              readonly familyName: string;
              readonly birthDate: string | null;
              readonly nationality: string | null;
              readonly documentType: string | null;
              readonly documentNumber: string | null;
              readonly documentExpiry: string | null;
            }>`
              SELECT traveller."travellerIndex"::integer AS "index", person.id::text AS "personId",
                     person."givenName", person."familyName", person."birthDate"::text AS "birthDate",
                     person.nationality::text AS nationality, traveller."documentType",
                     person."passportNumber" AS "documentNumber", person."passportExpiry"::text AS "documentExpiry"
                FROM "sales"."lead_traveller" AS traveller
                JOIN "crm"."person" AS person ON person.id = traveller."personId" AND person."agencyId" = traveller."agencyId"
               WHERE traveller."agencyId" = ${agencyId}::uuid AND traveller."leadId" = ${leadId}::uuid
               ORDER BY traveller."travellerIndex"
            `.execute(database)
          ).rows;
          const documents = (
            await sql<DocumentRow & { readonly personId: string }>`
              SELECT document.id::text AS id, document."personId"::text AS "personId", document.filename,
                     document.mime, document."sizeBytes", document."uploadedAt"
                FROM "crm"."person_document" AS document
               WHERE document."agencyId" = ${agencyId}::uuid AND document."leadId" = ${leadId}::uuid
               ORDER BY document."uploadedAt", document.id
            `.execute(database)
          ).rows;
          const complete =
            (
              await sql<{ readonly complete: boolean }>`
              SELECT integration.lead_traveller_data_complete(${agencyId}::uuid, ${leadId}::uuid) AS "complete"
            `.execute(database)
            ).rows[0]?.complete === true;
          const expected = (
            await sql<{ readonly expected: number }>`
              SELECT GREATEST(COALESCE(
                       (SELECT CASE WHEN (version."canonicalPayload" #>> '{quote,adults}') ~ '^[0-9]{1,3}$'
                               THEN (version."canonicalPayload" #>> '{quote,adults}')::integer
                                    + CASE WHEN (version."canonicalPayload" #>> '{quote,children}') ~ '^[0-9]{1,3}$'
                                           THEN (version."canonicalPayload" #>> '{quote,children}')::integer ELSE 0 END
                               END
                          FROM "sales"."quote_acceptance" AS acceptance
                          JOIN "sales"."quote_version" AS version
                            ON version.id = acceptance."versionId" AND version."agencyId" = acceptance."agencyId"
                          JOIN "sales"."quote" AS quote ON quote.id = version."quoteId" AND quote."agencyId" = version."agencyId"
                         WHERE acceptance."agencyId" = ${agencyId}::uuid AND quote."leadId" = ${leadId}::uuid
                         ORDER BY acceptance."acceptedAt" DESC LIMIT 1),
                       (SELECT lead."adultCount" + COALESCE(lead."childCount", 0) FROM "sales"."lead" AS lead
                         WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid),
                       1), 1)::integer AS expected
            `.execute(database)
          ).rows[0]?.expected;
          const views = travellers.map((traveller): TravellerView => {
            const own = documents.filter((document) => document.personId === traveller.personId);
            return {
              index: Number(traveller.index),
              personId: asOpaqueId(traveller.personId),
              givenName: traveller.givenName,
              familyName: traveller.familyName,
              birthDate: traveller.birthDate,
              nationality: traveller.nationality,
              documentType: traveller.documentType,
              documentNumber: traveller.documentNumber,
              documentExpiry: traveller.documentExpiry,
              complete:
                traveller.birthDate !== null &&
                traveller.nationality !== null &&
                traveller.documentNumber !== null &&
                traveller.documentExpiry !== null &&
                own.length > 0,
              documents: own.map(metaOf),
            };
          });
          return { expected: Number(expected ?? 1), complete, travellers: views };
        },
      ),

    readPersonDocument: (agencyId, documentId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRAVELLERS_READ,
        async (database) => {
          const row = (
            await sql<FileRow>`
              SELECT document.id::text AS id, document.filename, document.mime, document."sizeBytes",
                     document."uploadedAt", document."storagePath", document."encryptionIv",
                     document."authTag", document.sha256
                FROM "crm"."person_document" AS document
               WHERE document."agencyId" = ${agencyId}::uuid AND document.id = ${documentId}::uuid
            `.execute(database)
          ).rows[0];
          return row === undefined ? null : storedOf(row);
        },
      ),

    listTripDocuments: (agencyId, tripId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_READ,
        async (database) => {
          if (!(await tripExists(database, agencyId, tripId))) return null;
          const documents = (
            await sql<DocumentRow>`
              SELECT id::text AS id, filename, mime, "sizeBytes", "uploadedAt"
                FROM "trip_ops"."trip_document"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid
               ORDER BY "uploadedAt", id
            `.execute(database)
          ).rows;
          const links = (
            await sql<{ readonly active: number }>`
              SELECT count(*)::integer AS active FROM "trip_ops"."trip_docs_link"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid
                 AND "revokedAt" IS NULL AND "expiresAt" > now()
            `.execute(database)
          ).rows[0];
          return { documents: documents.map(metaOf), activeLinks: Number(links?.active ?? 0) };
        },
      ),

    addTripDocument: (agencyId, tripId, document, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_WRITE,
        async (database) => {
          if (!(await tripExists(database, agencyId, tripId))) return null;
          const count = (
            await sql<{ readonly count: number }>`
              SELECT count(*)::integer AS count FROM "trip_ops"."trip_document"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid
            `.execute(database)
          ).rows[0]?.count;
          if (Number(count ?? 0) >= TRIP_DOCUMENTS_MAX_PER_TRIP) {
            throw new TripDocumentError("TOO_MANY_DOCUMENTS");
          }
          const row = (
            await sql<DocumentRow>`
              INSERT INTO "trip_ops"."trip_document" (id, "agencyId", "tripId", filename, mime, "sizeBytes",
                "storagePath", "encryptionIv", "authTag", sha256, "uploadedByStaffPrincipalId")
              VALUES (${document.id}::uuid, ${agencyId}::uuid, ${tripId}::uuid, ${document.filename}, ${document.mime},
                ${document.file.sizeBytes}, ${document.file.storagePath}, ${Buffer.from(document.file.encryptionIv)},
                ${Buffer.from(document.file.authTag)}, ${document.file.sha256}, ${authorization.session.staffPrincipalId})
              RETURNING id::text AS id, filename, mime, "sizeBytes", "uploadedAt"
            `.execute(database)
          ).rows[0];
          if (row === undefined) throw new Error("Trip document insert returned no row");
          return metaOf(row);
        },
      ),

    readTripDocument: (agencyId, tripId, documentId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_READ,
        async (database) => {
          const row = (
            await sql<FileRow>`
              SELECT id::text AS id, filename, mime, "sizeBytes", "uploadedAt", "storagePath", "encryptionIv",
                     "authTag", sha256
                FROM "trip_ops"."trip_document"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid AND id = ${documentId}::uuid
            `.execute(database)
          ).rows[0];
          return row === undefined ? null : storedOf(row);
        },
      ),

    removeTripDocument: (agencyId, tripId, documentId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_WRITE,
        async (database) => {
          const row = (
            await sql<FileRow>`
              DELETE FROM "trip_ops"."trip_document"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid AND id = ${documentId}::uuid
              RETURNING id::text AS id, filename, mime, "sizeBytes", "uploadedAt", "storagePath", "encryptionIv",
                        "authTag", sha256
            `.execute(database)
          ).rows[0];
          return row === undefined ? null : storedOf(row).file;
        },
      ),

    publishTripDocuments: (agencyId, tripId, tokenHash, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_PUBLISH,
        async (database) => {
          if (!(await tripExists(database, agencyId, tripId))) return null;
          const documents = (
            await sql<{ readonly count: number }>`
              SELECT count(*)::integer AS count FROM "trip_ops"."trip_document"
               WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid
            `.execute(database)
          ).rows[0]?.count;
          if (Number(documents ?? 0) === 0) throw new TripDocumentError("NO_DOCUMENTS");
          const link = (
            await sql<{ readonly expiresAt: Date }>`
              INSERT INTO "trip_ops"."trip_docs_link" ("agencyId", "tripId", "tokenHash", "createdByStaffPrincipalId", "expiresAt")
              VALUES (${agencyId}::uuid, ${tripId}::uuid, ${Buffer.from(tokenHash)}, ${authorization.session.staffPrincipalId},
                ${tripDocsExpirySql(agencyId, tripId)})
              RETURNING "expiresAt"
            `.execute(database)
          ).rows[0];
          if (link === undefined) throw new Error("Trip documents link insert returned no row");
          const lead = (
            await sql<{ readonly leadId: string }>`
              SELECT quote."leadId"::text AS "leadId" FROM "sales"."quote" AS quote
               WHERE quote."agencyId" = ${agencyId}::uuid AND quote."convertedTripId" = ${tripId}::uuid
               ORDER BY quote."createdAt", quote.id LIMIT 1
            `.execute(database)
          ).rows[0];
          const leadId = lead === undefined ? null : asOpaqueId(lead.leadId);
          // Same transaction as the link: a rolled-back publication moves no card.
          if (leadId !== null) {
            await createTransactionalPipelinePort(database, agencyId).applyEvent(
              leadId,
              "TRIP_DOCS_PUBLISHED",
              "AUTOMATIC",
            );
          }
          return { tripId, expiresAt: new Date(link.expiresAt).toISOString(), leadId };
        },
      ),

    unpublishTripDocuments: (agencyId, tripId, authorization) =>
      inTransaction(
        agencyId,
        authorization,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_PUBLISH,
        async (database) => {
          if (!(await tripExists(database, agencyId, tripId))) return null;
          const revoked = await sql`
            UPDATE "trip_ops"."trip_docs_link" SET "revokedAt" = now()
             WHERE "agencyId" = ${agencyId}::uuid AND "tripId" = ${tripId}::uuid AND "revokedAt" IS NULL
          `.execute(database);
          return { revoked: Number(revoked.numAffectedRows ?? 0n) };
        },
      ),
  };
};
