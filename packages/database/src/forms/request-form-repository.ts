import {
  asOpaqueId,
  InputValidationError,
  type OpaqueId,
  type RequestFormDetail,
  type RequestFormRepository,
  type RequestFormSummary,
  type StaffAuthorizationOperationProof,
  type StaffPermissionId,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { assertStaffAuthorizationInTransaction } from "../trip-operations/operational-slice-repository.js";

type DatabaseShape = Record<string, never>;

const MANAGE: readonly StaffPermissionId[] = ["agency.manage_settings"];

/** Timestamps arrive as Date objects from pg; a text value is accepted too, for safety. */
const toDate = (value: Date | string): Date => (value instanceof Date ? value : new Date(value));

interface SummaryRow {
  readonly formId: string;
  readonly slug: string;
  readonly title: string | null;
  readonly isAccepting: boolean;
  readonly latestVersion: number;
  readonly lockVersion: string;
  readonly updatedAt: Date | string;
}

interface DetailRow {
  readonly formId: string;
  readonly slug: string;
  readonly draft: Record<string, unknown>;
  readonly isAccepting: boolean;
  readonly latestVersion: number;
  readonly lockVersion: string;
  readonly version: number | null;
  readonly publishedAt: Date | string | null;
  readonly definition: Record<string, unknown> | null;
}

const readDetail = async (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
  formId: OpaqueId,
): Promise<RequestFormDetail | null> => {
  const row = (
    await sql<DetailRow>`
      SELECT form.id::text AS "formId", form.slug, form.draft, form."isAccepting",
             form."latestVersion", form."lockVersion"::text AS "lockVersion",
             version.version, version."publishedAt", version.definition
        FROM sales.request_form AS form
        LEFT JOIN sales.request_form_version AS version
          ON version."formId" = form.id AND version.version = form."latestVersion"
       WHERE form."agencyId" = ${agencyId}::uuid AND form.id = ${formId}::uuid
    `.execute(database)
  ).rows[0];
  if (row === undefined) return null;
  return {
    formId: asOpaqueId(row.formId),
    slug: row.slug,
    isAccepting: row.isAccepting,
    latestVersion: row.latestVersion,
    lockVersion: BigInt(row.lockVersion),
    draft: row.draft,
    publishedVersion:
      row.version === null || row.publishedAt === null || row.definition === null
        ? null
        : {
            version: row.version,
            publishedAt: toDate(row.publishedAt),
            definition: row.definition,
          },
  };
};

/** Request form reads and protected writes; authorization is re-checked inside each transaction. */
export const createPostgresRequestFormRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): RequestFormRepository => {
  const inTransaction = <Result>(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        await assertStaffAuthorizationInTransaction(database, authorization, agencyId, MANAGE);
        return work(database);
      }),
    );

  /** Maps the database's input-validation SQLSTATE to the application error; anything else rethrows. */
  const mapInputError = (error: unknown): never => {
    if (error instanceof Error && (error as { readonly code?: unknown }).code === "22023") {
      throw new InputValidationError(error.message);
    }
    throw error;
  };

  return {
    async listForms(agencyId, authorization) {
      return inTransaction(agencyId, authorization, async (database) => {
        const rows = (
          await sql<SummaryRow>`
            SELECT form.id::text AS "formId", form.slug, form.draft->>'title' AS title,
                   form."isAccepting", form."latestVersion",
                   form."lockVersion"::text AS "lockVersion", form."updatedAt"
              FROM sales.request_form AS form
             WHERE form."agencyId" = ${agencyId}::uuid
             ORDER BY form.slug
          `.execute(database)
        ).rows;
        return rows.map((row): RequestFormSummary => ({
          formId: asOpaqueId(row.formId),
          slug: row.slug,
          title: row.title ?? "",
          isAccepting: row.isAccepting,
          latestVersion: row.latestVersion,
          lockVersion: BigInt(row.lockVersion),
          updatedAt: toDate(row.updatedAt),
        }));
      });
    },

    async readForm(agencyId, formId, authorization) {
      return inTransaction(agencyId, authorization, (database) =>
        readDetail(database, agencyId, formId),
      );
    },

    async createForm(agencyId, formId, slug, draft, authorization) {
      return inTransaction(agencyId, authorization, async (database) => {
        const outcome = await sql<{ readonly outcome: string }>`
          SELECT sales.create_request_form(
            ${agencyId}::uuid, ${formId}::uuid, ${slug}::text, ${JSON.stringify(draft)}::jsonb
          ) AS outcome
        `
          .execute(database)
          .catch(mapInputError);
        const result = outcome.rows[0]?.outcome;
        if (result !== "CREATED" && result !== "SLUG_TAKEN") {
          throw new Error("Request form create returned no outcome");
        }
        return result;
      });
    },

    async updateDraft(agencyId, formId, expectedLockVersion, draft, authorization) {
      return inTransaction(agencyId, authorization, async (database) => {
        const outcome = await sql<{ readonly outcome: string }>`
          SELECT sales.update_request_form_draft(
            ${agencyId}::uuid, ${formId}::uuid, ${expectedLockVersion.toString()}::bigint,
            ${JSON.stringify(draft)}::jsonb
          ) AS outcome
        `
          .execute(database)
          .catch(mapInputError);
        const result = outcome.rows[0]?.outcome;
        if (result !== "UPDATED" && result !== "STALE" && result !== "NOT_FOUND") {
          throw new Error("Request form draft update returned no outcome");
        }
        return result;
      });
    },

    async publish(agencyId, formId, expectedLockVersion, authorization) {
      return inTransaction(agencyId, authorization, async (database) => {
        const outcome = await sql<{ readonly outcome: string }>`
          SELECT sales.publish_request_form(
            ${agencyId}::uuid, ${formId}::uuid, ${expectedLockVersion.toString()}::bigint
          ) AS outcome
        `
          .execute(database)
          .catch(mapInputError);
        const result = outcome.rows[0]?.outcome;
        if (result !== "PUBLISHED" && result !== "STALE" && result !== "NOT_FOUND") {
          throw new Error("Request form publish returned no outcome");
        }
        return result;
      });
    },

    async unpublish(agencyId, formId, expectedLockVersion, authorization) {
      return inTransaction(agencyId, authorization, async (database) => {
        const outcome = await sql<{ readonly outcome: string }>`
          SELECT sales.unpublish_request_form(
            ${agencyId}::uuid, ${formId}::uuid, ${expectedLockVersion.toString()}::bigint
          ) AS outcome
        `
          .execute(database)
          .catch(mapInputError);
        const result = outcome.rows[0]?.outcome;
        if (
          result !== "UNPUBLISHED" &&
          result !== "UNCHANGED" &&
          result !== "NOT_PUBLISHED" &&
          result !== "STALE" &&
          result !== "NOT_FOUND"
        ) {
          throw new Error("Request form unpublish returned no outcome");
        }
        return result;
      });
    },
  };
};
