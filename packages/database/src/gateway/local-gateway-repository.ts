// The local side of the gateway sync. Everything goes through the job_runtime functions of migrations 0009
// and 0011; the worker and the admin runtime have no table privilege.

import type { GatewayLocalPort, GatewayStateRow } from "@travelos/backend-core";
import { sql } from "kysely";

import { createPostgresIntakeImport } from "../intake/intake-import.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

/** Worker side: slug lookup, the submission import (one transaction each) and the run record. */
export const createPostgresGatewayLocal = (
  persistence: PostgresPersistence<DatabaseShape>,
): GatewayLocalPort => {
  const intake = createPostgresIntakeImport(persistence);
  return {
    findFormIdBySlug: (slug) =>
      persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) => {
          const rows = (
            await sql<{ formId: string | null }>`
              SELECT job_runtime.find_request_form_id_by_slug(${slug}::text)::text AS "formId"
            `.execute(database)
          ).rows;
          return rows[0]?.formId ?? null;
        }),
      ),
    importSubmission: (submission) => intake.importSubmission(submission),
    recordRun: (run) =>
      persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) => {
          await sql`
            SELECT job_runtime.record_gateway_sync_run(
              ${new Date(run.at).toISOString()}::timestamptz, ${run.outcome}::text,
              ${run.errorKind}::text, ${run.deadLetterCount}::integer
            )
          `.execute(database);
        }),
      ),
  };
};

/** Admin side: the last recorded run. Null only if the singleton row is missing. */
export const readGatewayStateRow = (
  persistence: PostgresPersistence<DatabaseShape>,
): Promise<GatewayStateRow | null> =>
  persistence.transaction.runInTransaction(async (context) =>
    persistence.withTransactionContext(context, async (database) => {
      const row = (
        await sql<{
          lastSuccessAt: Date | null;
          lastErrorKind: GatewayStateRow["lastErrorKind"];
          deadLetterCount: number;
        }>`
          SELECT "lastSuccessAt", "lastErrorKind", "deadLetterCount"
            FROM integration.read_gateway_sync_state()
        `.execute(database)
      ).rows[0];
      if (row === undefined) return null;
      return {
        lastSuccessAt: row.lastSuccessAt === null ? null : new Date(row.lastSuccessAt),
        lastErrorKind: row.lastErrorKind,
        deadLetterCount: Number(row.deadLetterCount),
      };
    }),
  );
