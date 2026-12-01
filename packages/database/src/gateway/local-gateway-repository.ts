// The local side of the gateway sync. Everything goes through the job_runtime functions of migrations 0009
// and 0011; the worker and the admin runtime have no table privilege on the job tables.

import {
  GATEWAY_PULL_MAX_FAILURES,
  GATEWAY_PUSH_LEASE_SECONDS,
  GATEWAY_PUSH_MAX_ATTEMPTS,
  asOpaqueId,
  createPipelinePort,
  type GatewayEventOutcome,
  type GatewayLocalPort,
  type GatewayRetryResult,
  type GatewayPushJob,
  type GatewayStateRow,
  type FormPushRow,
  type QuotePushRow,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import { createPostgresIntakeImport } from "../intake/intake-import.js";
import { createWorkerPipelineStore } from "../pipeline/pipeline-store.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";

type DatabaseShape = Record<string, never>;

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

/** Worker side: slug lookup, the submission import, event application, the push queue and the run record. */
export const createPostgresGatewayLocal = (
  persistence: PostgresPersistence<DatabaseShape>,
): GatewayLocalPort => {
  const intake = createPostgresIntakeImport(persistence);
  const inTransaction = <Result>(
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> =>
    persistence.transaction.runInTransaction(async (context) =>
      persistence.withTransactionContext(context, work),
    );

  return {
    findFormIdBySlug: (slug) =>
      inTransaction(async (database) => {
        const rows = (
          await sql<{ formId: string | null }>`
            SELECT job_runtime.find_request_form_id_by_slug(${slug}::text)::text AS "formId"
          `.execute(database)
        ).rows;
        return rows[0]?.formId ?? null;
      }),

    importSubmission: (submission) => intake.importSubmission(submission),

    recordRun: (run) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.record_gateway_sync_run(
            ${new Date(run.at).toISOString()}::timestamptz, ${run.outcome}::text, ${run.errorKind}::text
          )
        `.execute(database);
      }),

    deadLetterRefs: (kind) =>
      inTransaction(async (database) =>
        (
          await sql<{ ref: string }>`
            SELECT ref FROM job_runtime.list_gateway_dead_letter_refs(${kind}::text) AS ref
          `.execute(database)
        ).rows.map((row) => row.ref),
      ),

    recordPullFailure: (kind, ref) =>
      inTransaction(async (database) => {
        const row = (
          await sql<{ dead: boolean }>`
            SELECT job_runtime.record_gateway_pull_failure(${kind}::text, ${ref}::text,
                                                           ${GATEWAY_PULL_MAX_FAILURES}::integer) AS dead
          `.execute(database)
        ).rows[0];
        return row?.dead === true;
      }),

    recordDeadLetter: (kind, ref, errorKind) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.record_gateway_dead_letter(${kind}::text, ${ref}::text, ${errorKind}::text)
        `.execute(database);
      }),

    // The rules, the comment and the pipeline move share one transaction: a failure anywhere rolls all
    // of it back (including the event log), so the event is handled again on the next run.
    applyEvent: (event) =>
      inTransaction(async (database) => {
        const row = (
          await sql<{
            outcome: GatewayEventOutcome;
            agencyId: string | null;
            leadId: string | null;
            comment: string | null;
          }>`
            SELECT outcome, "agencyId"::text AS "agencyId", "leadId"::text AS "leadId", "comment"
              FROM job_runtime.apply_gateway_event(
                ${event.id}::uuid, ${event.kind}::text, decode(${event.tokenHash}::text, 'hex'),
                ${JSON.stringify(event.payload)}::jsonb, ${event.clickedAt}::timestamptz)
          `.execute(database)
        ).rows[0];
        if (row === undefined) throw new Error("Gateway event returned no outcome");
        if (row.agencyId !== null && row.leadId !== null) {
          const pipeline = createPipelinePort(
            createWorkerPipelineStore(database),
            asOpaqueId(row.agencyId),
          );
          if (row.outcome === "ACCEPTED") {
            await pipeline.applyEvent(asOpaqueId(row.leadId), "CUSTOMER_ACCEPTED", "CUSTOMER_LINK");
          } else if (row.outcome === "CHANGES_RECORDED") {
            await pipeline.onCustomerRequestedChanges(asOpaqueId(row.leadId), row.comment);
          }
        }
        return row.outcome;
      }),

    claimPush: (now, limit) =>
      inTransaction(async (database) =>
        (
          await sql<{
            pushId: string;
            pushKind: "QUOTE" | "FORM";
            subjectId: string;
            attempts: number;
            version: string;
          }>`
            SELECT "pushId"::text AS "pushId", "pushKind", "subjectId"::text AS "subjectId", attempts,
                   version::text AS version
              FROM job_runtime.claim_gateway_push(${new Date(now).toISOString()}::timestamptz,
                                                  ${limit}::integer, ${GATEWAY_PUSH_LEASE_SECONDS}::integer)
          `.execute(database)
        ).rows.map((row): GatewayPushJob => ({
          id: row.pushId,
          kind: row.pushKind,
          subjectId: row.subjectId,
          attempts: Number(row.attempts),
          version: row.version,
        })),
      ),

    readQuotePushRows: (quoteId) =>
      inTransaction(async (database) =>
        (
          await sql<{
            tokenHash: Buffer;
            payload: unknown;
            quoteState: string;
            linkExpiresAt: Date;
            revokedAt: Date | null;
            isLatest: boolean;
            acceptedAt: Date | null;
          }>`
            SELECT "tokenHash", payload, "quoteState", "linkExpiresAt", "revokedAt", "isLatest", "acceptedAt"
              FROM job_runtime.read_gateway_quote_push(${quoteId}::uuid)
          `.execute(database)
        ).rows.map((row): QuotePushRow => ({
          tokenHash: Buffer.from(row.tokenHash).toString("hex"),
          payload: row.payload,
          quoteState: row.quoteState,
          linkExpiresAt: new Date(row.linkExpiresAt).toISOString(),
          revokedAt: iso(row.revokedAt),
          isLatest: row.isLatest,
          acceptedAt: iso(row.acceptedAt),
        })),
      ),

    readFormPushRow: (formId) =>
      inTransaction(async (database) => {
        const row = (
          await sql<{
            slug: string;
            latestVersion: number;
            isAccepting: boolean;
            definition: unknown;
          }>`
            SELECT slug, "latestVersion", "isAccepting", definition
              FROM job_runtime.read_gateway_form_push(${formId}::uuid)
          `.execute(database)
        ).rows[0];
        return row === undefined
          ? null
          : ({
              slug: row.slug,
              latestVersion: Number(row.latestVersion),
              isAccepting: row.isAccepting,
              definition: row.definition,
            } satisfies FormPushRow);
      }),

    completePush: (job) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.complete_gateway_push(${job.id}::uuid, ${job.version}::bigint)
        `.execute(database);
      }),

    failPush: (job, failure) =>
      inTransaction(async (database) => {
        await sql`
          SELECT job_runtime.fail_gateway_push(
            ${job.id}::uuid, ${job.version}::bigint, ${new Date(failure.now).toISOString()}::timestamptz,
            ${failure.errorKind}::text, ${failure.delaySeconds}::integer, ${GATEWAY_PUSH_MAX_ATTEMPTS}::integer,
            ${failure.permanent}::boolean)
        `.execute(database);
      }),
  };
};

/** Admin side: the last recorded run, the queue depth and the dead letters. */
export const readGatewayStateRow = (
  persistence: PostgresPersistence<DatabaseShape>,
): Promise<GatewayStateRow | null> =>
  persistence.transaction.runInTransaction(async (context) =>
    persistence.withTransactionContext(context, async (database) => {
      const row = (
        await sql<{
          lastSuccessAt: Date | null;
          lastErrorKind: GatewayStateRow["lastErrorKind"];
          pendingPush: number;
          deadLetterCount: number;
          oldestDeadLetterAgeSeconds: string | number | null;
        }>`
          SELECT "lastSuccessAt", "lastErrorKind", "pendingPush", "deadLetterCount",
                 "oldestDeadLetterAgeSeconds"
            FROM integration.read_gateway_sync_state()
        `.execute(database)
      ).rows[0];
      if (row === undefined) return null;
      return {
        lastSuccessAt: row.lastSuccessAt === null ? null : new Date(row.lastSuccessAt),
        lastErrorKind: row.lastErrorKind,
        pendingPush: Number(row.pendingPush),
        deadLetterCount: Number(row.deadLetterCount),
        oldestDeadLetterAgeSeconds:
          row.oldestDeadLetterAgeSeconds === null ? null : Number(row.oldestDeadLetterAgeSeconds),
      };
    }),
  );

/** Admin side: the owner's "retry the dead letters". Returns how many of each kind were put back. */
export const retryGatewayDeadLetters = (
  persistence: PostgresPersistence<DatabaseShape>,
): Promise<GatewayRetryResult> =>
  persistence.transaction.runInTransaction(async (context) =>
    persistence.withTransactionContext(context, async (database) => {
      const row = (
        await sql<{ pushes: number; pulls: number; conversions: number }>`
          SELECT pushes, pulls, conversions FROM integration.retry_gateway_dead_letters()
        `.execute(database)
      ).rows[0];
      return {
        pushes: Number(row?.pushes ?? 0),
        pulls: Number(row?.pulls ?? 0),
        conversions: Number(row?.conversions ?? 0),
      };
    }),
  );
