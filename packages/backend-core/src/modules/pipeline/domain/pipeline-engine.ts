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

/** Who caused the change. Staff moves are not automation: they go straight to the protected move. */
export type PipelineActor = "STAFF" | "AUTOMATIC" | "CUSTOMER_LINK";

/** The actors the decision rules apply to. */
export type AutomationActor = Exclude<PipelineActor, "STAFF">;

/**
 * NO_TARGET: the event has no target stage in this Agency. CLOSED: the card is in CONCLUIDO.
 * BACKWARD_BLOCKED: an automation may not move a card to a stage at or before its current one.
 * FORWARD and CUSTOMER_ACTION: the move is allowed.
 */
export type MoveDecisionReason =
  "FORWARD" | "CUSTOMER_ACTION" | "RESEND" | "BACKWARD_BLOCKED" | "CLOSED" | "NO_TARGET";

export interface PipelineStagePoint {
  readonly stageId: string;
  readonly position: number;
  readonly type: StageType;
}

export interface MoveDecisionInput {
  readonly current: PipelineStagePoint;
  readonly target: PipelineStagePoint | null;
  readonly event: PipelineEvent;
  readonly actor: AutomationActor;
}

export interface MoveDecision {
  readonly move: boolean;
  readonly reason: MoveDecisionReason;
}

/**
 * Rules:
 * - No target stage: nothing moves.
 * - CONCLUIDO is closed to automations and customer actions (a late acceptance does not reopen it).
 * - CUSTOMER_LINK: any other stage may move, including backwards (a customer can ask for changes).
 * - QUOTE_SENT from an EM_TRABALHO stage (a card sent back for rework, e.g. "A reformular") may move
 *   backwards to the send stage: the RESEND reason.
 * - AUTOMATIC: only a target strictly after the current position moves the card.
 * A move to the same stage is never a move: it reports BACKWARD_BLOCKED.
 */
export const decideMove = (input: MoveDecisionInput): MoveDecision => {
  const { current, target, event, actor } = input;
  if (target === null) return { move: false, reason: "NO_TARGET" };
  if (target.stageId === current.stageId) return { move: false, reason: "BACKWARD_BLOCKED" };
  if (current.type === "CONCLUIDO") return { move: false, reason: "CLOSED" };
  if (actor === "CUSTOMER_LINK") return { move: true, reason: "CUSTOMER_ACTION" };
  if (target.position > current.position) return { move: true, reason: "FORWARD" };
  if (event === "QUOTE_SENT" && current.type === "EM_TRABALHO") {
    return { move: true, reason: "RESEND" };
  }
  return { move: false, reason: "BACKWARD_BLOCKED" };
};
