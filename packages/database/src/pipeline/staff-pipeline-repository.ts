import {
  LeadNotFoundError,
  PipelineStageNotFoundError,
  PipelineStaleError,
  asOpaqueId,
  createPipelinePort,
  createStaffPipelineOperations,
  PipelineConflictError,
  PipelineLeadNotFoundError,
  type PipelineBoard,
  type PipelineBoardLead,
  type PipelineLostReasonView,
  type PipelineRepository,
  type PipelineStageView,
  type PipelineStageInput,
  type PipelineLostReasonInput,
  type PipelineEvent,
  type OpaqueId,
  type StaffAuthorizationOperationProof,
  type StaffPermissionId,
  type StaffPipelineOperations,
  type StaffPipelineOperationsDependencies,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import { createStaffAccessRepository } from "../staff-access/staff-access-repository.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import {
  assertStaffAuthorizationInTransaction,
  mapPostgresMutationError,
} from "../trip-operations/operational-slice-repository.js";
import { createSqlPipelineStore } from "./pipeline-store.js";

type DatabaseShape = Record<string, never>;

/** Permission policy per repository command; re-checked inside each transaction. */
const PERMISSIONS = Object.freeze({
  VIEW: Object.freeze(["sales.view"] as const satisfies readonly StaffPermissionId[]),
  MOVE: Object.freeze(["sales.edit"] as const satisfies readonly StaffPermissionId[]),
  SETTINGS: Object.freeze([
    "agency.manage_settings",
  ] as const satisfies readonly StaffPermissionId[]),
});

const first = <Row>(rows: readonly Row[]): Row | null => rows[0] ?? null;
const iso = (value: Date | null): string | null => (value === null ? null : value.toISOString());
const resultOf = (rows: readonly { readonly result: string }[]): string => {
  const row = first(rows);
  if (row === null) throw new Error("PostgreSQL returned no pipeline outcome");
  return row.result;
};

interface LostReasonRow {
  readonly id: string;
  readonly label: string;
  readonly position: number;
  readonly archived: boolean;
  readonly lockVersion: string;
}

const readLostReasons = async (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
  activeOnly: boolean,
): Promise<PipelineLostReasonView[]> => {
  const rows = (
    await sql<LostReasonRow>`
      SELECT reason.id::text AS id, reason.label, reason.position, reason.archived,
             reason."lockVersion"::text AS "lockVersion"
        FROM sales.lost_reason AS reason
       WHERE reason."agencyId" = ${agencyId}::uuid AND (NOT ${activeOnly}::boolean OR NOT reason.archived)
       ORDER BY reason.position
    `.execute(database)
  ).rows;
  return rows.map((reason): PipelineLostReasonView => ({
    id: asOpaqueId(reason.id),
    label: reason.label,
    position: reason.position,
    archived: reason.archived,
    lockVersion: BigInt(reason.lockVersion),
  }));
};

export const createPostgresPipelineRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): PipelineRepository => {
  const inTransaction = async <Result>(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
    permissions: readonly StaffPermissionId[],
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) => {
          await assertStaffAuthorizationInTransaction(
            database,
            { ...authorization, requiredPermissionIds: [...permissions] },
            agencyId,
            permissions,
          );
          return work(database);
        }),
      );
    } catch (error) {
      throw mapPostgresMutationError(error);
    }
  };

  return {
    async listBoard(agencyId, filter, authorization): Promise<PipelineBoard> {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const stages = (
          await sql<{
            id: string;
            name: string;
            color: string;
            position: number;
            type: PipelineStageView["type"];
            archived: boolean;
            lockVersion: string;
          }>`
            SELECT stage.id::text AS id, stage.name, stage.color, stage.position, stage.type, stage.archived,
                   stage."lockVersion"::text AS "lockVersion"
              FROM sales.pipeline_stage AS stage
             WHERE stage."agencyId" = ${agencyId}::uuid AND NOT stage.archived
             ORDER BY stage.position
          `.execute(database)
        ).rows;
        const leads = (
          await sql<{
            id: string;
            displayName: string;
            stageId: string;
            tags: string[];
            lockVersion: string;
            stageChangedAt: Date;
            depositReceivedAt: Date | null;
            lostReasonId: string | null;
            intakeChannel: string;
          }>`
            SELECT lead.id::text AS id,
                   btrim(concat_ws(' ', lead."contactGivenName", lead."contactFamilyName")) AS "displayName",
                   lead."stageId"::text AS "stageId", lead.tags, lead."lockVersion"::text AS "lockVersion",
                   lead."stageChangedAt", lead."depositReceivedAt", lead."lostReasonId"::text AS "lostReasonId",
                   lead."intakeChannel"
              FROM sales.lead AS lead
             WHERE lead."agencyId" = ${agencyId}::uuid
               AND (${filter.stageId}::uuid IS NULL OR lead."stageId" = ${filter.stageId}::uuid)
             ORDER BY lead."stageChangedAt" DESC, lead.id
             LIMIT 500
          `.execute(database)
        ).rows;
        const lostReasons = await readLostReasons(database, agencyId, true);
        return {
          stages: stages.map((stage): PipelineStageView => ({
            id: asOpaqueId(stage.id),
            name: stage.name,
            color: stage.color,
            position: stage.position,
            type: stage.type,
            archived: stage.archived,
            lockVersion: BigInt(stage.lockVersion),
          })),
          leads: leads.map((lead): PipelineBoardLead => ({
            id: asOpaqueId(lead.id),
            displayName: lead.displayName,
            stageId: asOpaqueId(lead.stageId),
            tags: lead.tags,
            lockVersion: BigInt(lead.lockVersion),
            stageChangedAt: lead.stageChangedAt.toISOString(),
            depositReceivedAt: iso(lead.depositReceivedAt),
            lostReasonId: lead.lostReasonId === null ? null : asOpaqueId(lead.lostReasonId),
            intakeChannel: lead.intakeChannel,
          })),
          lostReasons,
        };
      });
    },

    async moveCard(agencyId, leadId, expectedLockVersion, toStageId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.MOVE, async (database) =>
        createSqlPipelineStore(database).moveStage({
          agencyId,
          leadId,
          expectedLockVersion,
          toStageId,
          actor: "STAFF",
          staffPrincipalId: authorization.session.staffPrincipalId,
          reason: null,
        }),
      );
    },

    async markLost(agencyId, leadId, expectedLockVersion, lostReasonId, note, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.MOVE, async (database) => {
        const store = createSqlPipelineStore(database);
        if ((await store.readLead(agencyId, leadId)) === null) return "NOT_FOUND";
        const reason = first(
          (
            await sql<{ id: string }>`
              SELECT reason.id::text AS id FROM sales.lost_reason AS reason
               WHERE reason."agencyId" = ${agencyId}::uuid AND reason.id = ${lostReasonId}::uuid AND NOT reason.archived
            `.execute(database)
          ).rows,
        );
        if (reason === null) return "INVALID_LOST_REASON";
        const target = await store.readAutomationTarget(agencyId, "MARKED_LOST");
        if (target === null) return "NO_TARGET";
        const set = await sql<{ leadId: string }>`
          UPDATE sales.lead AS lead
             SET "lostReasonId" = ${lostReasonId}::uuid,
                 "lockVersion" = lead."lockVersion" + 1,
                 "updatedAt" = date_trunc('milliseconds', clock_timestamp())
           WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
             AND lead."lockVersion" = ${expectedLockVersion.toString()}::bigint
          RETURNING lead.id::text AS "leadId"
        `.execute(database);
        if (set.rows.length !== 1) return "STALE";
        const moved = await store.moveStage({
          agencyId,
          leadId,
          expectedLockVersion: expectedLockVersion + 1n,
          toStageId: target.stageId,
          actor: "STAFF",
          staffPrincipalId: authorization.session.staffPrincipalId,
          reason: note,
        });
        if (moved === "MOVED" || moved === "UNCHANGED") return moved;
        // The reason was written above in this transaction. Throwing rolls that write back with the
        // failed move, so a Lead never keeps a lost reason without its stage change.
        if (moved === "STALE") throw new PipelineStaleError();
        if (moved === "NOT_FOUND") throw new LeadNotFoundError();
        throw new PipelineStageNotFoundError();
      });
    },

    async markDepositReceived(agencyId, leadId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.MOVE, async (database) => {
        const port = createPipelinePort(createSqlPipelineStore(database), agencyId);
        try {
          await port.markDepositReceived(leadId);
          return "EVALUATED";
        } catch (error) {
          if (error instanceof PipelineLeadNotFoundError) return "NOT_FOUND";
          if (error instanceof PipelineConflictError) return "STALE";
          throw error;
        }
      });
    },

    async upsertStage(agencyId, input: PipelineStageInput, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.SETTINGS, async (database) =>
        resultOf(
          (
            await sql<{ result: string }>`
              SELECT sales.upsert_pipeline_stage(${agencyId}::uuid, ${input.stageId}::uuid,
                ${input.expectedLockVersion === null ? null : input.expectedLockVersion.toString()}::bigint,
                ${input.name}, ${input.color}, ${input.position}::integer, ${input.type}) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async archiveStage(agencyId, stageId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.SETTINGS, async (database) =>
        resultOf(
          (
            await sql<{ result: string }>`
              SELECT sales.archive_pipeline_stage(${agencyId}::uuid, ${stageId}::uuid) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async listLostReasons(agencyId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) =>
        readLostReasons(database, agencyId, false),
      );
    },

    async upsertLostReason(agencyId, input: PipelineLostReasonInput, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.SETTINGS, async (database) =>
        resultOf(
          (
            await sql<{ result: string }>`
              SELECT sales.upsert_lost_reason(${agencyId}::uuid, ${input.reasonId}::uuid,
                ${input.expectedLockVersion === null ? null : input.expectedLockVersion.toString()}::bigint,
                ${input.label}, ${input.position}::integer) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async archiveLostReason(agencyId, reasonId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.SETTINGS, async (database) =>
        resultOf(
          (
            await sql<{ result: string }>`
              SELECT sales.archive_lost_reason(${agencyId}::uuid, ${reasonId}::uuid) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async setAutomation(agencyId, event: PipelineEvent, stageId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.SETTINGS, async (database) =>
        resultOf(
          (
            await sql<{ result: string }>`
              SELECT sales.set_pipeline_automation(${agencyId}::uuid, ${event}::text,
                ${stageId === null ? null : stageId}::uuid) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },
  };
};

export const createPostgresStaffPipelineOperations = (
  persistence: PostgresPersistence<DatabaseShape>,
  dependencies: Pick<StaffPipelineOperationsDependencies, "sessionResolver" | "nowEpochMs">,
): StaffPipelineOperations =>
  createStaffPipelineOperations({
    ...dependencies,
    repository: createPostgresPipelineRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
  });
