import type { OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  decideMove,
  type MoveDecisionReason,
  type AutomationActor,
  type PipelineActor,
  type PipelineEvent,
  type PipelineStagePoint,
} from "../domain/pipeline-engine.js";

export type PipelineStageRecord = PipelineStagePoint;

export interface PipelineLeadRecord {
  readonly leadId: OpaqueId;
  readonly agencyId: OpaqueId;
  readonly stage: PipelineStageRecord;
  readonly lockVersion: bigint;
  readonly depositReceivedAt: string | null;
}

export interface MoveStageInput {
  readonly agencyId: OpaqueId;
  readonly leadId: OpaqueId;
  readonly expectedLockVersion: bigint;
  readonly toStageId: string;
  readonly actor: PipelineActor;
  readonly staffPrincipalId: string | null;
  readonly reason: string | null;
}

/** Outcomes of sales.move_lead_stage. */
export type MoveStageOutcome = "MOVED" | "UNCHANGED" | "STALE" | "NOT_FOUND" | "INVALID_STAGE";

export type DepositOutcome = "RECORDED" | "ALREADY_RECORDED" | "STALE" | "NOT_FOUND";

/**
 * Persistence behind the engine. Implementations run inside the caller's transaction, so a hook
 * shares the commit of the change that triggered it. Stage changes go only through moveStage.
 */
export interface PipelineStore {
  readLead(agencyId: OpaqueId, leadId: OpaqueId): Promise<PipelineLeadRecord | null>;
  readAutomationTarget(
    agencyId: OpaqueId,
    event: PipelineEvent,
  ): Promise<PipelineStageRecord | null>;
  /** The first non-archived EM_OPERACAO stage by position. */
  readFirstOperationalStage(agencyId: OpaqueId): Promise<PipelineStageRecord | null>;
  moveStage(input: MoveStageInput): Promise<MoveStageOutcome>;
  recordDepositReceived(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    expectedLockVersion: bigint,
  ): Promise<DepositOutcome>;
  /** The Lead whose accepted quote produced this trip; null for a trip without a quote. */
  readLeadForTrip(agencyId: OpaqueId, tripId: OpaqueId): Promise<OpaqueId | null>;
  /** True when the trip has reservations and every one is CONFIRMED with a supplier reference. */
  tripReservationsConfirmed(agencyId: OpaqueId, tripId: OpaqueId): Promise<boolean>;
  /**
   * Whether every traveller of the linked trip has supplied their data. Task 10 captures that data.
   * TODO(Task 10): replace the constant false with the real check. Until then READY_FOR_BOOKING never fires.
   */
  travellerDataComplete(agencyId: OpaqueId, leadId: OpaqueId): Promise<boolean>;
}

export type PipelineApplyReason = MoveDecisionReason | "PREREQUISITES_PENDING";

export interface PipelineApplyOutcome {
  readonly moved: boolean;
  readonly reason: PipelineApplyReason;
  readonly toStageId: string | null;
}

/**
 * Runs one piece of work per item and keeps going when one fails. Returns how many succeeded and how
 * many failed; the failure itself is never inspected here, so no data from it leaves this function.
 */
export const settleEach = async <Item>(
  items: readonly Item[],
  work: (item: Item) => Promise<unknown>,
): Promise<{ readonly succeeded: number; readonly failed: number }> => {
  let succeeded = 0;
  let failed = 0;
  for (const item of items) {
    try {
      await work(item);
      succeeded += 1;
    } catch {
      failed += 1;
    }
  }
  return { succeeded, failed };
};

export interface PipelinePort {
  applyEvent(
    leadId: OpaqueId,
    event: PipelineEvent,
    actor: AutomationActor,
    note?: string | null,
  ): Promise<PipelineApplyOutcome>;
  /** The customer-side request-changes action (arrives with Tasks 8 and 10) applies through this. */
  onCustomerRequestedChanges(leadId: OpaqueId, note: string | null): Promise<PipelineApplyOutcome>;
  /** Records the deposit, then evaluates READY_FOR_BOOKING in the same call. */
  markDepositReceived(leadId: OpaqueId): Promise<PipelineApplyOutcome>;
  /** After a trip is created for an accepted quote: GANHO moves to the first EM_OPERACAO stage. */
  enterOperationalStage(leadId: OpaqueId): Promise<PipelineApplyOutcome>;
  /**
   * Called in the transaction of every reservation write. When the trip's reservations are all confirmed,
   * RESERVATIONS_CONFIRMED applies to the trip's Lead (forward-only, like every automation).
   */
  onReservationsChanged(tripId: OpaqueId): Promise<PipelineApplyOutcome>;
}

export class PipelineConflictError extends Error {
  readonly code = "CONFLICT" as const;

  constructor() {
    super("The Lead changed while the pipeline was moving it; retry the change");
    this.name = "PipelineConflictError";
  }
}

export class PipelineLeadNotFoundError extends Error {
  readonly code = "NOT_FOUND" as const;

  constructor() {
    super("Lead resource not found");
    this.name = "PipelineLeadNotFoundError";
  }
}

const MAXIMUM_ATTEMPTS = 3;
const REASON_MAXIMUM_LENGTH = 500;

const historyReason = (event: PipelineEvent, note: string | null | undefined): string => {
  const reason =
    note === null || note === undefined || note.trim() === "" ? event : `${event}: ${note.trim()}`;
  return reason.slice(0, REASON_MAXIMUM_LENGTH);
};

const notMoved = (reason: PipelineApplyReason): PipelineApplyOutcome => ({
  moved: false,
  reason,
  toStageId: null,
});

/** Engine bound to one Agency and one store (and so one transaction). */
export const createPipelinePort = (store: PipelineStore, agencyId: OpaqueId): PipelinePort => {
  const applyEvent: PipelinePort["applyEvent"] = async (leadId, event, actor, note = null) => {
    for (let attempt = 1; attempt <= MAXIMUM_ATTEMPTS; attempt += 1) {
      const lead = await store.readLead(agencyId, leadId);
      if (lead === null) throw new PipelineLeadNotFoundError();
      const target = await store.readAutomationTarget(agencyId, event);
      const decision = decideMove({ current: lead.stage, target, event, actor });
      if (!decision.move || target === null) return notMoved(decision.reason);
      if (
        event === "READY_FOR_BOOKING" &&
        (lead.depositReceivedAt === null || !(await store.travellerDataComplete(agencyId, leadId)))
      ) {
        return notMoved("PREREQUISITES_PENDING");
      }
      const outcome = await store.moveStage({
        agencyId,
        leadId,
        expectedLockVersion: lead.lockVersion,
        toStageId: target.stageId,
        actor,
        staffPrincipalId: null,
        reason: historyReason(event, note),
      });
      if (outcome === "STALE") continue;
      if (outcome === "MOVED") {
        return { moved: true, reason: decision.reason, toStageId: target.stageId };
      }
      if (outcome === "NOT_FOUND") throw new PipelineLeadNotFoundError();
      throw new Error(`Unexpected pipeline move outcome: ${outcome}`);
    }
    throw new PipelineConflictError();
  };

  return {
    applyEvent,
    onCustomerRequestedChanges: (leadId, note) =>
      applyEvent(leadId, "CUSTOMER_REQUESTED_CHANGES", "CUSTOMER_LINK", note),
    async markDepositReceived(leadId) {
      for (let attempt = 1; attempt <= MAXIMUM_ATTEMPTS; attempt += 1) {
        const lead = await store.readLead(agencyId, leadId);
        if (lead === null) throw new PipelineLeadNotFoundError();
        const deposit = await store.recordDepositReceived(agencyId, leadId, lead.lockVersion);
        if (deposit === "NOT_FOUND") throw new PipelineLeadNotFoundError();
        if (deposit === "STALE") continue;
        return applyEvent(leadId, "READY_FOR_BOOKING", "AUTOMATIC");
      }
      throw new PipelineConflictError();
    },
    async onReservationsChanged(tripId) {
      const leadId = await store.readLeadForTrip(agencyId, tripId);
      if (leadId === null) return notMoved("NO_TARGET");
      if (!(await store.tripReservationsConfirmed(agencyId, tripId))) {
        return notMoved("PREREQUISITES_PENDING");
      }
      return applyEvent(leadId, "RESERVATIONS_CONFIRMED", "AUTOMATIC");
    },
    async enterOperationalStage(leadId) {
      const lead = await store.readLead(agencyId, leadId);
      if (lead === null) throw new PipelineLeadNotFoundError();
      // Only an accepted (GANHO) card moves on; any other stage is left alone.
      if (lead.stage.type !== "GANHO") return notMoved("BACKWARD_BLOCKED");
      const operational = await store.readFirstOperationalStage(agencyId);
      if (operational === null) return notMoved("NO_TARGET");
      return applyStageMove(store, agencyId, leadId, operational.stageId, "TRIP_CREATED");
    },
  };
};

/** Moves to a known stage with the automatic actor, retrying on a stale read like applyEvent. */
const applyStageMove = async (
  store: PipelineStore,
  agencyId: OpaqueId,
  leadId: OpaqueId,
  toStageId: string,
  reason: string,
): Promise<PipelineApplyOutcome> => {
  for (let attempt = 1; attempt <= MAXIMUM_ATTEMPTS; attempt += 1) {
    const lead = await store.readLead(agencyId, leadId);
    if (lead === null) throw new PipelineLeadNotFoundError();
    if (lead.stage.stageId === toStageId) return notMoved("BACKWARD_BLOCKED");
    const outcome = await store.moveStage({
      agencyId,
      leadId,
      expectedLockVersion: lead.lockVersion,
      toStageId,
      actor: "AUTOMATIC",
      staffPrincipalId: null,
      reason,
    });
    if (outcome === "STALE") continue;
    if (outcome === "MOVED") return { moved: true, reason: "FORWARD", toStageId };
    if (outcome === "NOT_FOUND") throw new PipelineLeadNotFoundError();
    throw new Error(`Unexpected pipeline move outcome: ${outcome}`);
  }
  throw new PipelineConflictError();
};
