import {
  createPipelinePort,
  type DepositOutcome,
  type MoveStageInput,
  type MoveStageOutcome,
  type PipelineLeadRecord,
  type PipelinePort,
  type PipelineStageRecord,
  type PipelineStore,
} from "@travelos/backend-core";
import { asOpaqueId, type OpaqueId } from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

type DatabaseShape = Record<string, never>;

const first = <Row>(rows: readonly Row[]): Row | null => rows[0] ?? null;

interface LeadRow {
  readonly leadId: string;
  readonly stageId: string;
  readonly position: number;
  readonly type: PipelineStageRecord["type"];
  readonly lockVersion: string;
  readonly depositReceivedAt: Date | null;
}

const mapLead = (agencyId: OpaqueId, row: LeadRow): PipelineLeadRecord => ({
  leadId: asOpaqueId(row.leadId),
  agencyId,
  stage: { stageId: row.stageId, position: row.position, type: row.type },
  lockVersion: BigInt(row.lockVersion),
  depositReceivedAt: row.depositReceivedAt === null ? null : row.depositReceivedAt.toISOString(),
});

const mapStage = (row: {
  stageId: string;
  position: number;
  type: PipelineStageRecord["type"];
}) => ({
  stageId: row.stageId,
  position: row.position,
  type: row.type,
});

/** The first text column of the first row, as the SQL functions return their outcomes. */
const outcomeOf = (rows: readonly { readonly result: string }[]): string => {
  const row = first(rows);
  if (row === null) throw new Error("PostgreSQL returned no pipeline outcome");
  return row.result;
};

/**
 * True when every expected traveller of the Lead has the required data and at least one document. One narrow
 * function answers it for both runtimes (migration 0013): neither needs to read the traveller tables.
 */
const travellerDataComplete = async (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
  leadId: OpaqueId,
): Promise<boolean> =>
  first(
    (
      await sql<{ complete: boolean }>`
        SELECT integration.lead_traveller_data_complete(${agencyId}::uuid, ${leadId}::uuid) AS "complete"
      `.execute(database)
    ).rows,
  )?.complete === true;

/**
 * The Admin runtime's store: reads the pipeline tables and changes stages only through
 * sales.move_lead_stage. Bound to the caller's transaction, so a hook commits with its change.
 */
export const createSqlPipelineStore = (database: Kysely<DatabaseShape>): PipelineStore => ({
  async readLead(agencyId, leadId) {
    const row = first(
      (
        await sql<LeadRow>`
          SELECT lead.id::text AS "leadId", stage.id::text AS "stageId", stage.position, stage.type,
                 lead."lockVersion"::text AS "lockVersion", lead."depositReceivedAt"
            FROM sales.lead AS lead
            JOIN sales.pipeline_stage AS stage
              ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
           WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapLead(agencyId, row);
  },

  async readAutomationTarget(agencyId, event) {
    const row = first(
      (
        await sql<{ stageId: string; position: number; type: PipelineStageRecord["type"] }>`
          SELECT stage.id::text AS "stageId", stage.position, stage.type
            FROM sales.pipeline_automation AS automation
            JOIN sales.pipeline_stage AS stage
              ON stage.id = automation."stageId" AND stage."agencyId" = automation."agencyId"
           WHERE automation."agencyId" = ${agencyId}::uuid AND automation.event = ${event}
             AND NOT stage.archived
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapStage(row);
  },

  async readFirstOperationalStage(agencyId) {
    const row = first(
      (
        await sql<{ stageId: string; position: number; type: PipelineStageRecord["type"] }>`
          SELECT stage.id::text AS "stageId", stage.position, stage.type
            FROM sales.pipeline_stage AS stage
           WHERE stage."agencyId" = ${agencyId}::uuid AND stage.type = 'EM_OPERACAO' AND NOT stage.archived
           ORDER BY stage.position
           LIMIT 1
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapStage(row);
  },

  async moveStage(input: MoveStageInput): Promise<MoveStageOutcome> {
    return outcomeOf(
      (
        await sql<{ result: string }>`
          SELECT sales.move_lead_stage(${input.agencyId}::uuid, ${input.leadId}::uuid,
                                       ${input.expectedLockVersion.toString()}::bigint, ${input.toStageId}::uuid,
                                       ${input.actor}::text, ${input.staffPrincipalId}::text, ${input.reason}::text) AS "result"
        `.execute(database)
      ).rows,
    ) as MoveStageOutcome;
  },

  async recordDepositReceived(agencyId, leadId, expectedLockVersion): Promise<DepositOutcome> {
    const current = first(
      (
        await sql<{ recorded: boolean; lockVersion: string }>`
          SELECT lead."depositReceivedAt" IS NOT NULL AS "recorded", lead."lockVersion"::text AS "lockVersion"
            FROM sales.lead AS lead
           WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
        `.execute(database)
      ).rows,
    );
    if (current === null) return "NOT_FOUND";
    if (current.recorded) return "ALREADY_RECORDED";
    const updated = await sql<{ leadId: string }>`
      UPDATE sales.lead AS lead
         SET "depositReceivedAt" = date_trunc('milliseconds', clock_timestamp()),
             "lockVersion" = lead."lockVersion" + 1,
             "updatedAt" = date_trunc('milliseconds', clock_timestamp())
       WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
         AND lead."lockVersion" = ${expectedLockVersion.toString()}::bigint
         AND lead."depositReceivedAt" IS NULL
      RETURNING lead.id::text AS "leadId"
    `.execute(database);
    return updated.rows.length === 1 ? "RECORDED" : "STALE";
  },

  async readLeadForTrip(agencyId, tripId) {
    const row = first(
      (
        await sql<{ leadId: string }>`
          SELECT quote."leadId"::text AS "leadId"
            FROM sales.quote AS quote
           WHERE quote."agencyId" = ${agencyId}::uuid AND quote."convertedTripId" = ${tripId}::uuid
           ORDER BY quote."createdAt", quote.id
           LIMIT 1
        `.execute(database)
      ).rows,
    );
    return row === null ? null : asOpaqueId(row.leadId);
  },

  async tripReservationsConfirmed(agencyId, tripId) {
    const counts = first(
      (
        await sql<{ total: number; confirmed: number }>`
          SELECT count(*)::integer AS total,
                 (count(*) FILTER (WHERE reservation.state = 'CONFIRMED'
                                     AND btrim(reservation."supplierReference") <> ''))::integer AS confirmed
            FROM trip_ops.reservation AS reservation
           WHERE reservation."agencyId" = ${agencyId}::uuid AND reservation."tripId" = ${tripId}::uuid
        `.execute(database)
      ).rows,
    );
    return counts !== null && counts.total > 0 && counts.total === counts.confirmed;
  },

  travellerDataComplete: (agencyId, leadId) => travellerDataComplete(database, agencyId, leadId),
});

/**
 * The worker's store. The worker role has no privilege on the sales schema, so every read and the
 * move go through the narrow job_runtime functions of migration 0007.
 */
export const createWorkerPipelineStore = (database: Kysely<DatabaseShape>): PipelineStore => ({
  async readLead(agencyId, leadId) {
    const row = first(
      (
        await sql<LeadRow>`
          SELECT ${leadId}::text AS "leadId", "stageId"::text AS "stageId", "position", "type",
                 "lockVersion"::text AS "lockVersion", "depositReceivedAt"
            FROM job_runtime.read_lead_pipeline(${agencyId}::uuid, ${leadId}::uuid)
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapLead(agencyId, row);
  },

  async readAutomationTarget(agencyId, event) {
    const row = first(
      (
        await sql<{ stageId: string; position: number; type: PipelineStageRecord["type"] }>`
          SELECT "stageId"::text AS "stageId", "position", "type"
            FROM job_runtime.read_automation_target(${agencyId}::uuid, ${event}::text)
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapStage(row);
  },

  async readFirstOperationalStage(agencyId) {
    const row = first(
      (
        await sql<{ stageId: string; position: number; type: PipelineStageRecord["type"] }>`
          SELECT "stageId"::text AS "stageId", "position", "type"
            FROM job_runtime.read_first_operational_stage(${agencyId}::uuid)
        `.execute(database)
      ).rows,
    );
    return row === null ? null : mapStage(row);
  },

  async moveStage(input) {
    // A customer action (accept, ask for changes) is recorded with the customer link as the actor.
    if (input.actor === "CUSTOMER_LINK") {
      return outcomeOf(
        (
          await sql<{ result: string }>`
            SELECT job_runtime.move_lead_stage_for_customer_link(${input.agencyId}::uuid, ${input.leadId}::uuid,
                                                                 ${input.expectedLockVersion.toString()}::bigint,
                                                                 ${input.toStageId}::uuid, ${input.reason}::text) AS "result"
          `.execute(database)
        ).rows,
      ) as MoveStageOutcome;
    }
    return outcomeOf(
      (
        await sql<{ result: string }>`
          SELECT job_runtime.move_lead_stage_for_job(${input.agencyId}::uuid, ${input.leadId}::uuid,
                                                     ${input.expectedLockVersion.toString()}::bigint,
                                                     ${input.toStageId}::uuid, ${input.reason}::text) AS "result"
        `.execute(database)
      ).rows,
    ) as MoveStageOutcome;
  },

  async recordDepositReceived() {
    throw new Error("The worker never records deposits");
  },

  async readLeadForTrip() {
    throw new Error("The worker never evaluates trip reservations");
  },

  async tripReservationsConfirmed() {
    throw new Error("The worker never evaluates trip reservations");
  },

  travellerDataComplete: (agencyId, leadId) => travellerDataComplete(database, agencyId, leadId),
});

/** The engine for an Agency, bound to the caller's transaction (the admin runtime's connection). */
export const createTransactionalPipelinePort = (
  database: Kysely<DatabaseShape>,
  agencyId: OpaqueId,
): PipelinePort => createPipelinePort(createSqlPipelineStore(database), agencyId);
