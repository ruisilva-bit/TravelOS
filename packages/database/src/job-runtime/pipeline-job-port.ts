import {
  asOpaqueId,
  createPipelinePort,
  settleEach,
  type PipelineEvent,
} from "@travelos/backend-core";
import { sql } from "kysely";

import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

export interface TripDatesCounts {
  readonly started: number;
  readonly ended: number;
  /** Leads whose move failed; each was rolled back on its own and the sweep carried on. */
  readonly failed: number;
}

export interface PipelineJobPort {
  readonly runTripDates: (today: string) => Promise<TripDatesCounts>;
  /** Tags Leads whose sent quote is three days old and still waits for the customer. */
  readonly runFollowUpTags: (today: string) => Promise<number>;
}

interface TripDateRow {
  readonly agencyId: string;
  readonly leadId: string;
  readonly endDate: string;
}

/**
 * Worker-scoped pipeline jobs. Each Lead is handled in its own transaction, so one failing card does
 * not roll back the others. The engine decides every move (forward-only, so a sweep that catches up
 * after an outage is safe to repeat); the database only reads and writes through the job_runtime
 * functions of migration 0007.
 */
export const createPostgresPipelineJobPort = (
  persistence: PostgresPersistence<DatabaseShape>,
): PipelineJobPort => ({
  async runTripDates(today) {
    // Every trip that has started by today, including trips that started before an outage.
    const rows = (
      await persistence.withConnection((database) =>
        sql<TripDateRow>`
          SELECT "agencyId"::text AS "agencyId", "leadId"::text AS "leadId", "endDate"::text AS "endDate"
            FROM job_runtime.list_trip_date_leads(${today}::date)
        `.execute(database),
      )
    ).rows;
    let started = 0;
    let ended = 0;
    const settled = await settleEach(rows, async (row) => {
      // Dates are ISO yyyy-mm-dd, so string order is calendar order.
      const event: PipelineEvent = row.endDate < today ? "TRIP_ENDED" : "TRIP_STARTED";
      const moved = await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) =>
          createPipelinePort(createWorkerPipelineStore(database), asOpaqueId(row.agencyId))
            .applyEvent(asOpaqueId(row.leadId), event, "AUTOMATIC")
            .then((outcome) => outcome.moved),
        ),
      );
      if (moved && event === "TRIP_ENDED") ended += 1;
      if (moved && event === "TRIP_STARTED") started += 1;
    });
    return { started, ended, failed: settled.failed };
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
    await settleEach(rows, async (row) => {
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
    });
    return tagged;
  },
});
