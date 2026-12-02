import {
  LeadNotFoundError,
  PipelineStageNotFoundError,
  PipelineStaleError,
  asOpaqueId,
  createPipelinePort,
  createStaffPipelineOperations,
  PipelineConflictError,
  PipelineLeadNotFoundError,
  PIPELINE_BOARD_LEAD_LIMIT,
  PIPELINE_EVENTS,
  type PipelineAutomationView,
  type PipelineBoard,
  type PipelineBoardLead,
  type PipelineLeadInfo,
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

interface StageRow {
  readonly id: string;
  readonly name: string;
  readonly color: string;
  readonly position: number;
  readonly type: PipelineStageView["type"];
  readonly archived: boolean;
  readonly lockVersion: string;
}

interface BoardLeadRow {
  readonly id: string;
  readonly displayName: string;
  readonly customerName: string;
  readonly stageId: string;
  readonly tags: string[];
  readonly lockVersion: string;
  readonly stageChangedAt: Date;
  readonly depositReceivedAt: Date | null;
  readonly lostReasonId: string | null;
  readonly intakeChannel: string;
  readonly destination: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly valueMinor: string | null;
  readonly valueCurrencyCode: string | null;
  readonly daysInStage: number;
}

interface LeadInfoRow {
  readonly stageId: string;
  readonly stageName: string;
  readonly stageType: PipelineStageView["type"];
  readonly stageColor: string;
  readonly depositReceivedAt: Date | null;
  readonly tags: string[];
  readonly intakeChannel: string;
  readonly destination: string | null;
  readonly travelStartDate: string | null;
  readonly travelEndDate: string | null;
  readonly adultCount: number | null;
  readonly childCount: number | null;
  readonly formAnswers: unknown;
}

const answerText = (value: unknown): string | null => {
  if (typeof value === "string") return value.trim() === "" ? null : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    const parts = value.map(answerText).filter((part): part is string => part !== null);
    return parts.length === 0 ? null : parts.join(", ");
  }
  if (typeof value === "object" && value !== null) {
    const range = value as { start?: unknown; end?: unknown };
    if (typeof range.start === "string" && typeof range.end === "string") {
      return `${range.start} – ${range.end}`;
    }
  }
  return null;
};

/** Website form answers (label and display text only). Anything unexpected is skipped, never thrown. */
const toFormAnswers = (raw: unknown): PipelineLeadInfo["formAnswers"] => {
  if (typeof raw !== "object" || raw === null) return null;
  const form = raw as { formTitle?: unknown; questions?: unknown };
  if (!Array.isArray(form.questions)) return null;
  const questions = form.questions.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const { label, value } = entry as { label?: unknown; value?: unknown };
    const text = answerText(value);
    return typeof label === "string" && text !== null ? [{ label, value: text }] : [];
  });
  return {
    formTitle: typeof form.formTitle === "string" ? form.formTitle : null,
    questions,
  };
};

const toStageView = (stage: StageRow): PipelineStageView => ({
  id: asOpaqueId(stage.id),
  name: stage.name,
  color: stage.color,
  position: stage.position,
  type: stage.type,
  archived: stage.archived,
  lockVersion: BigInt(stage.lockVersion),
});

/** Event names in engine order, so the automation list is stable and complete. */
const PIPELINE_EVENT_ROWS = PIPELINE_EVENTS.map(
  (event, index) => sql`(${event}::text, ${index}::integer)`,
);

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
        // Archived stages stay visible only while they still hold Leads; the board never hides a card.
        const stages = (
          await sql<StageRow>`
            SELECT stage.id::text AS id, stage.name, stage.color, stage.position, stage.type, stage.archived,
                   stage."lockVersion"::text AS "lockVersion"
              FROM sales.pipeline_stage AS stage
             WHERE stage."agencyId" = ${agencyId}::uuid
               AND (NOT stage.archived OR EXISTS (
                     SELECT 1 FROM sales.lead AS held
                      WHERE held."agencyId" = stage."agencyId" AND held."stageId" = stage.id))
             ORDER BY stage.position
          `.execute(database)
        ).rows;
        // One statement for every card: the Customer name, the latest live quote and its value, and the
        // Lisbon calendar days in stage. The value is the quote override, else the sum of its base lines.
        const leads = (
          await sql<BoardLeadRow>`
            SELECT card.*
              FROM (
                SELECT lead.id::text AS id,
                       btrim(concat_ws(' ', lead."contactGivenName", lead."contactFamilyName")) AS "displayName",
                       COALESCE(customer."displayName",
                                btrim(concat_ws(' ', lead."contactGivenName", lead."contactFamilyName"))) AS "customerName",
                       lead."stageId"::text AS "stageId", lead.tags, lead."lockVersion"::text AS "lockVersion",
                       lead."stageChangedAt", lead."depositReceivedAt", lead."lostReasonId"::text AS "lostReasonId",
                       lead."intakeChannel",
                       COALESCE(latest.destination, lead.destination) AS destination,
                       COALESCE(latest."startDate", to_char(lead."travelStartDate", 'YYYY-MM-DD')) AS "startDate",
                       COALESCE(latest."endDate", to_char(lead."travelEndDate", 'YYYY-MM-DD')) AS "endDate",
                       latest."valueMinor"::text AS "valueMinor", latest."currencyCode" AS "valueCurrencyCode",
                       GREATEST(((now() AT TIME ZONE 'Europe/Lisbon')::date
                         - (lead."stageChangedAt" AT TIME ZONE 'Europe/Lisbon')::date), 0)::integer AS "daysInStage"
                  FROM sales.lead AS lead
                  LEFT JOIN crm.customer AS customer
                    ON customer.id = lead."customerId" AND customer."agencyId" = lead."agencyId"
                  LEFT JOIN LATERAL (
                    SELECT quote.destination,
                           to_char(quote."startDate", 'YYYY-MM-DD') AS "startDate",
                           to_char(quote."endDate", 'YYYY-MM-DD') AS "endDate",
                           quote."currencyCode",
                           COALESCE(quote."pvpOverrideMinor", (
                             SELECT COALESCE(sum(line."pvpMinor" * line.quantity), 0)
                               FROM sales.quote_line AS line
                              WHERE line."quoteId" = quote.id AND line."agencyId" = quote."agencyId"
                                AND line.section = 'BASE'
                           )) AS "valueMinor"
                      FROM sales.quote AS quote
                     WHERE quote."leadId" = lead.id AND quote."agencyId" = lead."agencyId"
                       AND quote.state NOT IN ('ARCHIVED', 'DECLINED')
                     ORDER BY quote."createdAt" DESC, quote.id DESC
                     LIMIT 1
                  ) AS latest ON true
                 WHERE lead."agencyId" = ${agencyId}::uuid
                   AND (${filter.stageId}::uuid IS NULL OR lead."stageId" = ${filter.stageId}::uuid)
                   AND (${filter.tag}::text IS NULL OR ${filter.tag}::text = ANY (lead.tags))
              ) AS card
             WHERE (${filter.search}::text IS NULL
                    OR strpos(lower(card."customerName"), lower(${filter.search}::text)) > 0
                    OR strpos(lower(COALESCE(card.destination, '')), lower(${filter.search}::text)) > 0)
             ORDER BY card."stageChangedAt" DESC, card.id
             LIMIT ${PIPELINE_BOARD_LEAD_LIMIT}
          `.execute(database)
        ).rows;
        const lostReasons = await readLostReasons(database, agencyId, true);
        return {
          stages: stages.map(toStageView),
          leads: leads.map((lead): PipelineBoardLead => ({
            id: asOpaqueId(lead.id),
            displayName: lead.displayName,
            customerName: lead.customerName,
            stageId: asOpaqueId(lead.stageId),
            tags: lead.tags,
            lockVersion: BigInt(lead.lockVersion),
            stageChangedAt: lead.stageChangedAt.toISOString(),
            depositReceivedAt: iso(lead.depositReceivedAt),
            lostReasonId: lead.lostReasonId === null ? null : asOpaqueId(lead.lostReasonId),
            intakeChannel: lead.intakeChannel,
            destination: lead.destination,
            startDate: lead.startDate,
            endDate: lead.endDate,
            valueMinor: lead.valueMinor === null ? null : BigInt(lead.valueMinor),
            valueCurrencyCode: lead.valueCurrencyCode,
            daysInStage: lead.daysInStage,
          })),
          lostReasons,
        };
      });
    },

    async getLeadInfo(agencyId, leadId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const row = (
          await sql<LeadInfoRow>`
            SELECT stage.id::text AS "stageId", stage.name AS "stageName", stage.type AS "stageType",
                   stage.color AS "stageColor", lead."depositReceivedAt", lead.tags, lead."intakeChannel",
                   lead.destination,
                   to_char(lead."travelStartDate", 'YYYY-MM-DD') AS "travelStartDate",
                   to_char(lead."travelEndDate", 'YYYY-MM-DD') AS "travelEndDate",
                   lead."adultCount", lead."childCount", lead."formAnswers"
              FROM sales.lead AS lead
              JOIN sales.pipeline_stage AS stage
                ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
             WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
          `.execute(database)
        ).rows[0];
        if (row === undefined) return null;
        return {
          stageId: asOpaqueId(row.stageId),
          stageName: row.stageName,
          stageType: row.stageType,
          stageColor: row.stageColor,
          depositReceivedAt: iso(row.depositReceivedAt),
          tags: row.tags,
          intakeChannel: row.intakeChannel,
          destination: row.destination,
          travelStartDate: row.travelStartDate,
          travelEndDate: row.travelEndDate,
          adultCount: row.adultCount,
          childCount: row.childCount,
          formAnswers: toFormAnswers(row.formAnswers),
        };
      });
    },

    async listStages(agencyId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) =>
        (
          await sql<StageRow>`
            SELECT stage.id::text AS id, stage.name, stage.color, stage.position, stage.type, stage.archived,
                   stage."lockVersion"::text AS "lockVersion"
              FROM sales.pipeline_stage AS stage
             WHERE stage."agencyId" = ${agencyId}::uuid
             ORDER BY stage.position
          `.execute(database)
        ).rows.map(toStageView),
      );
    },

    async listAutomations(agencyId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const rows = (
          await sql<{ event: PipelineEvent; stageId: string | null }>`
            SELECT event.name AS event, automation."stageId"::text AS "stageId"
              FROM (VALUES ${sql.join(PIPELINE_EVENT_ROWS)}) AS event(name, ord)
              LEFT JOIN sales.pipeline_automation AS automation
                ON automation.event = event.name AND automation."agencyId" = ${agencyId}::uuid
             ORDER BY event.ord
          `.execute(database)
        ).rows;
        return rows.map((row): PipelineAutomationView => ({
          event: row.event,
          stageId: row.stageId === null ? null : asOpaqueId(row.stageId),
        }));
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

    async clearDepositReceived(agencyId, leadId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.MOVE, async (database) => {
        const cleared = await sql<{ leadId: string }>`
          UPDATE sales.lead AS lead
             SET "depositReceivedAt" = NULL,
                 "lockVersion" = lead."lockVersion" + 1,
                 "updatedAt" = date_trunc('milliseconds', clock_timestamp())
           WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
             AND lead."depositReceivedAt" IS NOT NULL
          RETURNING lead.id::text AS "leadId"
        `.execute(database);
        if (cleared.rows.length === 1) return "CLEARED";
        const exists = await sql<{ present: boolean }>`
          SELECT true AS present FROM sales.lead AS lead
           WHERE lead."agencyId" = ${agencyId}::uuid AND lead.id = ${leadId}::uuid
        `.execute(database);
        // A Lead without a deposit mark is already in the requested state.
        return exists.rows.length === 1 ? "NOT_RECORDED" : "NOT_FOUND";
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
