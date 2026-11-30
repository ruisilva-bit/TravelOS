import { asOpaqueId, createPipelinePort, type PipelineEvent } from "@travelos/backend-core";
import { sql } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";

type DatabaseShape = Record<string, never>;

export interface PipelineJobPort {
  /** Moves the cards of trips that start today (TRIP_STARTED) or have ended (TRIP_ENDED). */
  readonly runTripDates: (
    today: string,
  ) => Promise<{ readonly started: number; readonly ended: number }>;
  /** Tags Leads whose sent quote is three days old and still waits for the customer. */
  readonly runFollowUpTags: (today: string) => Promise<number>;
}

/**
 * Worker-scoped pipeline jobs. Each Lead is handled in its own transaction, so one failing card does
 * not roll back the others. The engine decides every move; the database only reads and writes through
 * the job_runtime functions of migration 0007.
 */
export const createPostgresPipelineJobPort = (
  persistence: PostgresPersistence<DatabaseShape>,
): PipelineJobPort => ({
  async runTripDates(today) {
    const rows = (
      await persistence.withConnection((database) =>
        sql<{ agencyId: string; leadId: string; startDate: string; endDate: string }>`
          SELECT "agencyId"::text AS "agencyId", "leadId"::text AS "leadId",
                 "startDate"::text AS "startDate", "endDate"::text AS "endDate"
            FROM job_runtime.list_trip_date_leads(${today}::date)
        `.execute(database),
      )
    ).rows;
    let started = 0;
    let ended = 0;
    for (const row of rows) {
      // Dates are ISO yyyy-mm-dd, so string order is calendar order.
      const event: PipelineEvent | null =
        row.endDate < today ? "TRIP_ENDED" : row.startDate === today ? "TRIP_STARTED" : null;
      if (event === null) continue;
      const moved = await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) =>
          createPipelinePort(createWorkerPipelineStore(database), asOpaqueId(row.agencyId))
            .applyEvent(asOpaqueId(row.leadId), event, "AUTOMATIC")
            .then((outcome) => outcome.moved),
        ),
      );
      if (moved && event === "TRIP_ENDED") ended += 1;
      if (moved && event === "TRIP_STARTED") started += 1;
    }
    return { started, ended };
  },

  async runFollowUpTags(today) {
    const rows = (
      await persistence.withConnection((database) =>
        sql<{ agencyId: string; leadId: string; lockVersion: string }>`
          SELECT "agencyId"::text AS "agencyId", "leadId"::text AS "leadId", "lockVersion"::text AS "lockVersion"
            FROM job_runtime.list_follow_up_candidates(${today}::date)
        `.execute(database),
      )
    ).rows;
    let tagged = 0;
    for (const row of rows) {
      const result = await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) => {
          const outcome = await sql<{ result: string }>`
            SELECT job_runtime.add_follow_up_due_tag(${row.agencyId}::uuid, ${row.leadId}::uuid,
                                                     ${row.lockVersion}::bigint) AS "result"
          `.execute(database);
          return outcome.rows[0]?.result;
        }),
      );
      if (result === "TAGGED") tagged += 1;
    }
    return tagged;
  },
});
