import { asOpaqueId, createPipelinePort } from "@travelos/backend-core";
import { sql } from "kysely";

import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

/**
 * Worker-scoped quote expiry. In one transaction the SECURITY DEFINER function turns each overdue SENT
 * quote into EXPIRED and returns its Agency and Lead; the pipeline then moves each Lead to its
 * QUOTE_EXPIRED target. A failure anywhere rolls back both, so the sweep is retried on the next tick.
 */
export const createPostgresQuoteExpiryPort = (
  persistence: PostgresPersistence<DatabaseShape>,
): { readonly expireQuotes: () => Promise<number> } => ({
  async expireQuotes() {
    return persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) => {
        const rows = (
          await sql<{ agencyId: string; leadId: string }>`
            SELECT "agencyId"::text AS "agencyId", "leadId"::text AS "leadId"
              FROM job_runtime.expire_quotes(now())
          `.execute(database)
        ).rows;
        for (const row of rows) {
          await createPipelinePort(
            createWorkerPipelineStore(database),
            asOpaqueId(row.agencyId),
          ).applyEvent(asOpaqueId(row.leadId), "QUOTE_EXPIRED", "AUTOMATIC");
        }
        return rows.length;
      }),
    );
  },
});
