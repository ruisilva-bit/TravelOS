import type { OpaqueId, PipelinePort } from "@travelos/backend-core";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createTransactionalPipelinePort } from "./pipeline-store.js";

type DatabaseShape = Record<string, never>;

export interface PipelineHooks {
  /**
   * Runs work against one Agency's pipeline in a single transaction. Quote hooks use the same
   * transaction as the quote change; this entry point serves paths that have no change of their own.
   */
  withPipeline<Result>(
    agencyId: OpaqueId,
    work: (port: PipelinePort) => Promise<Result>,
  ): Promise<Result>;
}

export const createPostgresPipelineHooks = (
  persistence: PostgresPersistence<DatabaseShape>,
): PipelineHooks => ({
  withPipeline: (agencyId, work) =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, async (database) =>
        work(createTransactionalPipelinePort(database, agencyId)),
      ),
    ),
});
