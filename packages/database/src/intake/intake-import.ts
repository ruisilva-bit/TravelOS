import {
  asOpaqueId,
  createPipelinePort,
  importSubmission,
  type ImportRequestRecord,
  type ImportRequestResult,
  type IntakeStore,
  type IntakeSubmission,
  type MatchPerson,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

export interface IntakeImport {
  /** Imports one website submission in its own transaction. Idempotent by submission.remoteId. */
  importSubmission(submission: IntakeSubmission): Promise<ImportRequestResult>;
}

const first = <Row>(rows: readonly Row[]): Row | null => rows[0] ?? null;

interface CandidateRow {
  readonly customerId: string;
  readonly personId: string;
  readonly surname: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly isPrimaryContact: boolean;
  readonly customerCreatedAt: Date;
}

/**
 * The worker's intake store. It reads and writes only through the job_runtime functions of migration 0009;
 * the worker role has no table privilege. Bound to one transaction by createPostgresIntakeImport.
 */
export const createWorkerIntakeStore = (database: Kysely<DatabaseShape>): IntakeStore => ({
  async readFormVersion(formId, version) {
    const row = first(
      (
        await sql<{ agencyId: string; definition: unknown }>`
          SELECT "agencyId"::text AS "agencyId", definition
            FROM job_runtime.read_request_form_version(${formId}::uuid, ${version}::integer)
        `.execute(database)
      ).rows,
    );
    return row === null ? null : { agencyId: row.agencyId, definition: row.definition };
  },

  async findCandidates(agencyId, email, phone) {
    const rows = (
      await sql<CandidateRow>`
        SELECT "customerId"::text AS "customerId", "personId"::text AS "personId", surname, email, phone,
               "isPrimaryContact", "customerCreatedAt"
          FROM job_runtime.find_intake_candidates(${agencyId}::uuid, ${email}::text, ${phone}::text)
      `.execute(database)
    ).rows;
    return rows.map((row): MatchPerson => ({
      customerId: row.customerId,
      personId: row.personId,
      surname: row.surname,
      email: row.email,
      phone: row.phone,
      isPrimaryContact: row.isPrimaryContact,
      customerCreatedAt: new Date(row.customerCreatedAt).toISOString(),
    }));
  },

  async importRequest(record: ImportRequestRecord) {
    const row = first(
      (
        await sql<{ leadId: string; created: boolean }>`
          SELECT "leadId"::text AS "leadId", created
            FROM job_runtime.import_request(
              ${record.formId}::uuid, ${record.agencyId}::uuid, ${record.remoteId}::text,
              ${record.linkCustomerId}::uuid, ${[...record.duplicateCustomerIds]}::uuid[],
              ${record.displayName}::text, ${record.givenName}::text, ${record.familyName}::text,
              ${record.email}::text, ${record.phone}::text, ${[...record.tags]}::text[],
              ${JSON.stringify(record.formAnswers)}::jsonb,
              ${record.destination}::text, ${record.originText}::text,
              ${record.travelStartDate}::date, ${record.travelEndDate}::date,
              ${record.adultCount}::integer, ${record.childCount}::integer,
              ${record.budgetMinor === null ? null : record.budgetMinor.toString()}::bigint,
              ${record.budgetCurrency}::text
            )
        `.execute(database)
      ).rows,
    );
    if (row === null) throw new Error("PostgreSQL returned no intake import result");
    return { leadId: row.leadId, created: row.created };
  },
});

/**
 * Worker-side website request import. Each submission runs in one transaction: the lead, a new customer
 * when one is needed, and the REQUEST_IMPORTED move commit together or not at all.
 */
export const createPostgresIntakeImport = (
  persistence: PostgresPersistence<DatabaseShape>,
): IntakeImport => ({
  importSubmission: (submission) =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) =>
        importSubmission(
          {
            store: createWorkerIntakeStore(database),
            pipelineFor: (agencyId) =>
              createPipelinePort(createWorkerPipelineStore(database), asOpaqueId(agencyId)),
          },
          submission,
        ),
      ),
    ),
});
