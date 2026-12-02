import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import { LeadNotFoundError } from "../../sales/application/staff-lead-operations.js";
import {
  PIPELINE_EVENTS,
  STAGE_TYPES,
  type PipelineEvent,
  type StageType,
} from "../domain/pipeline-engine.js";

/** Fixed policy per use case; the repository re-checks it inside each transaction. */
export const PIPELINE_PERMISSION_REQUIREMENTS = Object.freeze({
  VIEW: Object.freeze(["sales.view"] as const satisfies readonly StaffPermissionId[]),
  MOVE: Object.freeze(["sales.edit"] as const satisfies readonly StaffPermissionId[]),
  SETTINGS: Object.freeze([
    "agency.manage_settings",
  ] as const satisfies readonly StaffPermissionId[]),
});

/** The board shows at most this many Leads; it is a working view, not an export. */
export const PIPELINE_BOARD_LEAD_LIMIT = 500;
const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;

export interface PipelineStageView {
  readonly id: OpaqueId;
  readonly name: string;
  readonly color: string;
  readonly position: number;
  readonly type: StageType;
  readonly archived: boolean;
  readonly lockVersion: bigint;
}

export interface PipelineLostReasonView {
  readonly id: OpaqueId;
  readonly label: string;
  readonly position: number;
  readonly archived: boolean;
  readonly lockVersion: bigint;
}

export interface PipelineLostReasonInput {
  readonly reasonId: OpaqueId;
  /** null creates the reason; otherwise it must still be at this lock version. */
  readonly expectedLockVersion: bigint | null;
  readonly label: string;
  readonly position: number;
}

export interface PipelineBoardLead {
  readonly id: OpaqueId;
  readonly displayName: string;
  readonly stageId: OpaqueId;
  readonly tags: readonly string[];
  readonly lockVersion: bigint;
  readonly stageChangedAt: string;
  readonly depositReceivedAt: string | null;
  readonly lostReasonId: OpaqueId | null;
  readonly intakeChannel: string;
  /** The Lead's Customer display name, or the contact name when the Lead has no Customer yet. */
  readonly customerName: string;
  /** From the Lead's latest quote that is not archived or declined; null when there is none. */
  readonly destination: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  /** Quote total in minor units of valueCurrencyCode; null when the Lead has no such quote. */
  readonly valueMinor: bigint | null;
  readonly valueCurrencyCode: string | null;
  /** Whole calendar days in the current stage, counted in Europe/Lisbon. */
  readonly daysInStage: number;
}

/** What the Lead page needs beyond the Lead itself: stage, deposit mark, tags and the intake form data. */
export interface PipelineLeadInfo {
  readonly stageId: OpaqueId;
  readonly stageName: string;
  readonly stageType: StageType;
  readonly stageColor: string;
  readonly depositReceivedAt: string | null;
  readonly tags: readonly string[];
  readonly intakeChannel: string;
  readonly destination: string | null;
  readonly travelStartDate: string | null;
  readonly travelEndDate: string | null;
  readonly adultCount: number | null;
  readonly childCount: number | null;
  /** Website form answers as label and display text; empty when the Lead did not come from a form. */
  readonly formAnswers: {
    readonly formTitle: string | null;
    readonly questions: readonly { readonly label: string; readonly value: string }[];
  } | null;
}

export interface PipelineAutomationView {
  readonly event: PipelineEvent;
  readonly stageId: OpaqueId | null;
}

export interface PipelineBoard {
  readonly stages: readonly PipelineStageView[];
  readonly leads: readonly PipelineBoardLead[];
  readonly lostReasons: readonly PipelineLostReasonView[];
}

export interface PipelineBoardFilter {
  /** null shows every stage; otherwise only Leads in that stage. */
  readonly stageId: OpaqueId | null;
  /** Case-insensitive text matched against the customer name and the destination. */
  readonly search: string | null;
  /** Exact tag a Lead must carry. */
  readonly tag: string | null;
}

export interface PipelineStageInput {
  readonly stageId: OpaqueId;
  /** null creates the stage; otherwise the stage must still be at this lock version. */
  readonly expectedLockVersion: bigint | null;
  readonly name: string;
  readonly color: string;
  readonly position: number;
  readonly type: StageType;
}

/** Outcomes are the SQL functions' text results, mapped to errors by the operations below. */
export interface PipelineRepository {
  listBoard(
    agencyId: OpaqueId,
    filter: PipelineBoardFilter,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<PipelineBoard>;
  getLeadInfo(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<PipelineLeadInfo | null>;
  listStages(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly PipelineStageView[]>;
  listAutomations(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly PipelineAutomationView[]>;
  moveCard(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    expectedLockVersion: bigint,
    toStageId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  markLost(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    expectedLockVersion: bigint,
    lostReasonId: OpaqueId,
    note: string | null,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  markDepositReceived(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Clears the deposit mark. Never moves the card: stages only move forward through automations. */
  clearDepositReceived(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  upsertStage(
    agencyId: OpaqueId,
    input: PipelineStageInput,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  archiveStage(
    agencyId: OpaqueId,
    stageId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  setAutomation(
    agencyId: OpaqueId,
    event: PipelineEvent,
    stageId: OpaqueId | null,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  listLostReasons(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly PipelineLostReasonView[]>;
  upsertLostReason(
    agencyId: OpaqueId,
    input: PipelineLostReasonInput,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  archiveLostReason(
    agencyId: OpaqueId,
    reasonId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
}

export interface StaffPipelineOperations {
  listBoard(cookieHeader: unknown, filter: PipelineBoardFilter): Promise<PipelineBoard>;
  getLeadInfo(cookieHeader: unknown, leadId: OpaqueId): Promise<PipelineLeadInfo>;
  listStages(cookieHeader: unknown): Promise<readonly PipelineStageView[]>;
  listAutomations(cookieHeader: unknown): Promise<readonly PipelineAutomationView[]>;
  moveCard(
    cookieHeader: unknown,
    leadId: OpaqueId,
    input: { readonly expectedLockVersion: bigint; readonly toStageId: OpaqueId },
  ): Promise<void>;
  markLost(
    cookieHeader: unknown,
    leadId: OpaqueId,
    input: {
      readonly expectedLockVersion: bigint;
      readonly lostReasonId: OpaqueId;
      readonly note: string | null;
    },
  ): Promise<void>;
  markDepositReceived(cookieHeader: unknown, leadId: OpaqueId): Promise<void>;
  markDepositNotReceived(cookieHeader: unknown, leadId: OpaqueId): Promise<void>;
  upsertStage(cookieHeader: unknown, input: PipelineStageInput): Promise<void>;
  archiveStage(cookieHeader: unknown, stageId: OpaqueId): Promise<void>;
  setAutomation(
    cookieHeader: unknown,
    event: PipelineEvent,
    stageId: OpaqueId | null,
  ): Promise<void>;
  listLostReasons(cookieHeader: unknown): Promise<readonly PipelineLostReasonView[]>;
  upsertLostReason(cookieHeader: unknown, input: PipelineLostReasonInput): Promise<void>;
  archiveLostReason(cookieHeader: unknown, reasonId: OpaqueId): Promise<void>;
}

export interface StaffPipelineOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: PipelineRepository;
}

/** The Lead's card moved since it was read; the caller reloads the board and retries. */
export class PipelineStaleError extends Error {
  readonly code = "STALE" as const;

  constructor() {
    super("The pipeline changed since it was read");
    this.name = "PipelineStaleError";
  }
}

export class PipelineStageNotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor() {
    super("Pipeline stage not found");
    this.name = "PipelineStageNotFoundError";
  }
}

/** The target stage is archived, belongs to another Agency, or is not a stage the move may use. */
export class PipelineInvalidStageError extends Error {
  readonly code = "INVALID_STAGE" as const;

  constructor() {
    super("Pipeline target stage is not valid for this change");
    this.name = "PipelineInvalidStageError";
  }
}

/** The lost reason is archived or unknown to this Agency. */
export class PipelineInvalidLostReasonError extends Error {
  readonly code = "INVALID_LOST_REASON" as const;

  constructor() {
    super("Lost reason is not valid");
    this.name = "PipelineInvalidLostReasonError";
  }
}

/** Marking a Lead lost needs an active MARKED_LOST automation target; the Agency has none. */
export class PipelineNoTargetError extends Error {
  readonly code = "NO_TARGET" as const;

  constructor() {
    super("No active stage is set for the lost automation");
    this.name = "PipelineNoTargetError";
  }
}

/** Would leave the Agency without an active stage of some type (spec: at least one stage of each type). */
export class PipelineLastOfTypeError extends Error {
  readonly code = "LAST_OF_TYPE" as const;

  constructor() {
    super("The Agency must keep at least one active stage of each type");
    this.name = "PipelineLastOfTypeError";
  }
}

/** Archiving a stage that a Lead or an automation still uses. */
export class PipelineStageInUseError extends Error {
  readonly code = "IN_USE" as const;

  constructor(readonly usage: "LEADS" | "AUTOMATION") {
    super("Pipeline stage is still in use");
    this.name = "PipelineStageInUseError";
  }
}

export class PipelineLostReasonNotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor() {
    super("Lost reason not found");
    this.name = "PipelineLostReasonNotFoundError";
  }
}

const invalid = (message: string): never => {
  throw new InputValidationError(message);
};

const requireId = (value: unknown, label: string): OpaqueId => {
  try {
    return asOpaqueId(value as string);
  } catch {
    return invalid(`${label} is invalid`);
  }
};

const requireLockVersion = (value: unknown): bigint => {
  if (typeof value !== "bigint" || value < 1n || value > POSTGRES_BIGINT_MAX) {
    invalid("Pipeline expected lock version is invalid");
  }
  return value as bigint;
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/u;

const normalizeBoardFilter = (
  filter: Pick<PipelineBoardFilter, "search" | "tag">,
): Pick<PipelineBoardFilter, "search" | "tag"> => {
  const search = filter.search === null ? null : filter.search.trim();
  if (search !== null && (search.length < 1 || search.length > 100)) {
    invalid("Pipeline search text is invalid");
  }
  const tag = filter.tag === null ? null : filter.tag.trim();
  if (tag !== null && (tag.length < 1 || tag.length > 60)) invalid("Pipeline tag is invalid");
  return { search, tag };
};

const validateLostReasonInput = (input: PipelineLostReasonInput): PipelineLostReasonInput => {
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (label.length < 1 || label.length > 80) invalid("Lost reason label is invalid");
  if (!Number.isSafeInteger(input.position) || input.position < 1) {
    invalid("Lost reason position is invalid");
  }
  return {
    reasonId: requireId(input.reasonId, "Lost reason"),
    expectedLockVersion:
      input.expectedLockVersion === null ? null : requireLockVersion(input.expectedLockVersion),
    label,
    position: input.position,
  };
};

const validateStageInput = (input: PipelineStageInput): PipelineStageInput => {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 1 || name.length > 60) invalid("Pipeline stage name is invalid");
  if (typeof input.color !== "string" || !HEX_COLOR.test(input.color)) {
    invalid("Pipeline stage colour is invalid");
  }
  if (!Number.isSafeInteger(input.position) || input.position < 1) {
    invalid("Pipeline stage position is invalid");
  }
  if (!(STAGE_TYPES as readonly string[]).includes(input.type)) {
    invalid("Pipeline stage type is invalid");
  }
  return {
    stageId: requireId(input.stageId, "Pipeline stage"),
    expectedLockVersion:
      input.expectedLockVersion === null ? null : requireLockVersion(input.expectedLockVersion),
    name,
    color: input.color,
    position: input.position,
    type: input.type,
  };
};

/** Maps the text outcome of a card move to the public error vocabulary. */
const assertMoveOutcome = (outcome: string): void => {
  switch (outcome) {
    case "MOVED":
    case "UNCHANGED":
      return;
    case "STALE":
      throw new PipelineStaleError();
    case "NOT_FOUND":
      throw new LeadNotFoundError();
    case "INVALID_STAGE":
      throw new PipelineInvalidStageError();
    default:
      throw new Error(`Unexpected pipeline move outcome: ${outcome}`);
  }
};

export const createStaffPipelineOperations = (
  dependencies: StaffPipelineOperationsDependencies,
): StaffPipelineOperations => {
  const agencyOf = (authorization: StaffAuthorizationOperationProof): OpaqueId =>
    asOpaqueId(authorization.session.agencyId);

  const operations: StaffPipelineOperations = {
    async listBoard(cookieHeader, filter) {
      const stageId = filter.stageId === null ? null : requireId(filter.stageId, "Pipeline stage");
      const { search, tag } = normalizeBoardFilter(filter);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.VIEW,
      );
      return dependencies.repository.listBoard(
        agencyOf(authorization),
        { stageId, search, tag },
        authorization,
      );
    },

    async getLeadInfo(cookieHeader, leadId) {
      const normalizedLeadId = requireId(leadId, "Lead");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.VIEW,
      );
      const info = await dependencies.repository.getLeadInfo(
        agencyOf(authorization),
        normalizedLeadId,
        authorization,
      );
      if (info === null) throw new LeadNotFoundError();
      return info;
    },

    async listStages(cookieHeader) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.VIEW,
      );
      return dependencies.repository.listStages(agencyOf(authorization), authorization);
    },

    async listAutomations(cookieHeader) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.VIEW,
      );
      return dependencies.repository.listAutomations(agencyOf(authorization), authorization);
    },

    async moveCard(cookieHeader, leadId, input) {
      const normalizedLeadId = requireId(leadId, "Lead");
      const expectedLockVersion = requireLockVersion(input.expectedLockVersion);
      const toStageId = requireId(input.toStageId, "Pipeline stage");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.MOVE,
      );
      assertMoveOutcome(
        await dependencies.repository.moveCard(
          agencyOf(authorization),
          normalizedLeadId,
          expectedLockVersion,
          toStageId,
          authorization,
        ),
      );
    },

    async markLost(cookieHeader, leadId, input) {
      const normalizedLeadId = requireId(leadId, "Lead");
      const expectedLockVersion = requireLockVersion(input.expectedLockVersion);
      const lostReasonId = requireId(input.lostReasonId, "Lost reason");
      const note = input.note === null ? null : input.note.trim();
      if (note !== null && (note.length < 1 || note.length > 500)) invalid("Note is invalid");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.MOVE,
      );
      const outcome = await dependencies.repository.markLost(
        agencyOf(authorization),
        normalizedLeadId,
        expectedLockVersion,
        lostReasonId,
        note,
        authorization,
      );
      if (outcome === "INVALID_LOST_REASON") throw new PipelineInvalidLostReasonError();
      if (outcome === "NO_TARGET") throw new PipelineNoTargetError();
      assertMoveOutcome(outcome);
    },

    async markDepositReceived(cookieHeader, leadId) {
      const normalizedLeadId = requireId(leadId, "Lead");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.MOVE,
      );
      const outcome = await dependencies.repository.markDepositReceived(
        agencyOf(authorization),
        normalizedLeadId,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new LeadNotFoundError();
      if (outcome === "STALE") throw new PipelineStaleError();
    },

    async markDepositNotReceived(cookieHeader, leadId) {
      const normalizedLeadId = requireId(leadId, "Lead");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.MOVE,
      );
      const outcome = await dependencies.repository.clearDepositReceived(
        agencyOf(authorization),
        normalizedLeadId,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new LeadNotFoundError();
    },

    async upsertStage(cookieHeader, input) {
      const normalized = validateStageInput(input);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.SETTINGS,
      );
      const outcome = await dependencies.repository.upsertStage(
        agencyOf(authorization),
        normalized,
        authorization,
      );
      if (outcome === "STALE") throw new PipelineStaleError();
      if (outcome === "NOT_FOUND") throw new PipelineStageNotFoundError();
      if (outcome === "LAST_OF_TYPE") throw new PipelineLastOfTypeError();
    },

    async archiveStage(cookieHeader, stageId) {
      const normalizedStageId = requireId(stageId, "Pipeline stage");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.SETTINGS,
      );
      const outcome = await dependencies.repository.archiveStage(
        agencyOf(authorization),
        normalizedStageId,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new PipelineStageNotFoundError();
      if (outcome === "IN_USE") throw new PipelineStageInUseError("LEADS");
      if (outcome === "AUTOMATION_TARGET") throw new PipelineStageInUseError("AUTOMATION");
      if (outcome === "LAST_OF_TYPE") throw new PipelineLastOfTypeError();
    },

    async setAutomation(cookieHeader, event, stageId) {
      if (!(PIPELINE_EVENTS as readonly string[]).includes(event)) {
        invalid("Pipeline automation event is invalid");
      }
      const normalizedStageId = stageId === null ? null : requireId(stageId, "Pipeline stage");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.SETTINGS,
      );
      const outcome = await dependencies.repository.setAutomation(
        agencyOf(authorization),
        event,
        normalizedStageId,
        authorization,
      );
      if (outcome === "INVALID_STAGE") throw new PipelineInvalidStageError();
      if (outcome === "INVALID_EVENT") invalid("Pipeline automation event is invalid");
    },

    async listLostReasons(cookieHeader) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.VIEW,
      );
      return dependencies.repository.listLostReasons(agencyOf(authorization), authorization);
    },

    async upsertLostReason(cookieHeader, input) {
      const normalized = validateLostReasonInput(input);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.SETTINGS,
      );
      const outcome = await dependencies.repository.upsertLostReason(
        agencyOf(authorization),
        normalized,
        authorization,
      );
      if (outcome === "STALE") throw new PipelineStaleError();
      if (outcome === "NOT_FOUND") throw new PipelineLostReasonNotFoundError();
    },

    async archiveLostReason(cookieHeader, reasonId) {
      const normalizedReasonId = requireId(reasonId, "Lost reason");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        PIPELINE_PERMISSION_REQUIREMENTS.SETTINGS,
      );
      const outcome = await dependencies.repository.archiveLostReason(
        agencyOf(authorization),
        normalizedReasonId,
        authorization,
      );
      if (outcome === "NOT_FOUND") throw new PipelineLostReasonNotFoundError();
    },
  };
  return Object.freeze(operations);
};
