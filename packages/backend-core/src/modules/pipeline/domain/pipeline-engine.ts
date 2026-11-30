// Pipeline decision rules. Pure: no I/O. The database enforces the same stage rules through
// sales.move_lead_stage; this module decides whether an automation or customer event may move a card.

export const STAGE_TYPES = [
  "NOVO",
  "EM_TRABALHO",
  "A_ESPERA_CLIENTE",
  "GANHO",
  "PERDIDO",
  "EM_OPERACAO",
  "CONCLUIDO",
] as const;
export type StageType = (typeof STAGE_TYPES)[number];

/** Every event that has an automation row in sales.pipeline_automation (spec section 5). */
export const PIPELINE_EVENTS = [
  "REQUEST_IMPORTED",
  "QUOTE_CREATED",
  "QUOTE_SENT",
  "CUSTOMER_REQUESTED_CHANGES",
  "CUSTOMER_ACCEPTED",
  "QUOTE_EXPIRED",
  "MARKED_LOST",
  "READY_FOR_BOOKING",
  "RESERVATIONS_CONFIRMED",
  "TRIP_DOCS_PUBLISHED",
  "TRIP_STARTED",
  "TRIP_ENDED",
] as const;
export type PipelineEvent = (typeof PIPELINE_EVENTS)[number];

/** Who caused the change. STAFF moves come from the board; the others come from the system or a customer link. */
export type PipelineActor = "STAFF" | "AUTOMATIC" | "CUSTOMER_LINK";

/**
 * NO_TARGET: the event has no target stage in this Agency. CLOSED: the card is in CONCLUIDO.
 * BACKWARD_BLOCKED: an automation may not move a card to a stage at or before its current one.
 * FORWARD and CUSTOMER_ACTION: the move is allowed.
 */
export type MoveDecisionReason =
  "FORWARD" | "CUSTOMER_ACTION" | "BACKWARD_BLOCKED" | "CLOSED" | "NO_TARGET";

export interface PipelineStagePoint {
  readonly stageId: string;
  readonly position: number;
  readonly type: StageType;
}

export interface MoveDecisionInput {
  readonly current: PipelineStagePoint;
  readonly target: PipelineStagePoint | null;
  readonly event: PipelineEvent;
  readonly actor: PipelineActor;
}

export interface MoveDecision {
  readonly move: boolean;
  readonly reason: MoveDecisionReason;
}

/**
 * Rules:
 * - No target stage: nothing moves.
 * - STAFF: the board may move a card in any direction; a move to the same stage is a no-op.
 * - CONCLUIDO is closed to automations and customer actions (a late acceptance does not reopen it).
 * - CUSTOMER_LINK: any other stage may move, including backwards (a customer can ask for changes).
 * - AUTOMATIC: only a target strictly after the current position moves the card.
 * A move to the same stage is never a move: it reports BACKWARD_BLOCKED for non-staff actors.
 */
export const decideMove = (input: MoveDecisionInput): MoveDecision => {
  const { current, target, actor } = input;
  if (target === null) return { move: false, reason: "NO_TARGET" };
  if (actor === "STAFF") {
    return target.stageId === current.stageId
      ? { move: false, reason: "BACKWARD_BLOCKED" }
      : { move: true, reason: "FORWARD" };
  }
  if (current.type === "CONCLUIDO") return { move: false, reason: "CLOSED" };
  if (actor === "CUSTOMER_LINK") {
    return target.stageId === current.stageId
      ? { move: false, reason: "BACKWARD_BLOCKED" }
      : { move: true, reason: "CUSTOMER_ACTION" };
  }
  return target.position > current.position
    ? { move: true, reason: "FORWARD" }
    : { move: false, reason: "BACKWARD_BLOCKED" };
};
