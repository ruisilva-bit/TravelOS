import { describe, expect, it } from "vitest";

import {
  createPipelinePort,
  decideMove,
  settleEach,
  PipelineConflictError,
  type PipelineEvent,
  type PipelineLeadRecord,
  type PipelineStageRecord,
  type PipelineStore,
  type StageType,
} from "../../src/index.js";
import { asOpaqueId, type OpaqueId } from "../../src/shared-kernel/opaque-id.js";

const agencyId = asOpaqueId("abcdef12-3456-7abc-8def-000000000001");
const leadId = asOpaqueId("abcdef12-3456-7abc-8def-000000000002");

const stage = (
  id: string,
  position: number,
  type: StageType,
): { stageId: string; position: number; type: StageType } => ({
  stageId: id,
  position,
  type,
});

const novo = stage("s-novo", 1, "NOVO");
const proposta = stage("s-proposta", 3, "A_ESPERA_CLIENTE");
const reformular = stage("s-reformular", 4, "EM_TRABALHO");
const aceite = stage("s-aceite", 5, "GANHO");
const semResposta = stage("s-sem-resposta", 6, "PERDIDO");
const aguarda = stage("s-aguarda", 8, "EM_OPERACAO");
const emViagem = stage("s-em-viagem", 11, "EM_OPERACAO");
const concluida = stage("s-concluida", 12, "CONCLUIDO");

describe("decideMove", () => {
  it("allows an automatic forward move", () => {
    expect(
      decideMove({ current: novo, target: proposta, event: "QUOTE_SENT", actor: "AUTOMATIC" }),
    ).toEqual({ move: true, reason: "FORWARD" });
  });

  it("blocks an automatic backward move and an automatic move onto the same position", () => {
    expect(
      decideMove({ current: aceite, target: novo, event: "QUOTE_CREATED", actor: "AUTOMATIC" }),
    ).toEqual({ move: false, reason: "BACKWARD_BLOCKED" });
    expect(
      decideMove({
        current: aceite,
        target: aceite,
        event: "CUSTOMER_ACCEPTED",
        actor: "AUTOMATIC",
      }),
    ).toEqual({ move: false, reason: "BACKWARD_BLOCKED" });
  });

  it("lets a customer action move the card from any stage except CONCLUIDO, backwards included", () => {
    expect(
      decideMove({
        current: aceite,
        target: reformular,
        event: "CUSTOMER_REQUESTED_CHANGES",
        actor: "CUSTOMER_LINK",
      }),
    ).toEqual({ move: true, reason: "CUSTOMER_ACTION" });
    expect(
      decideMove({
        current: semResposta,
        target: aceite,
        event: "CUSTOMER_ACCEPTED",
        actor: "CUSTOMER_LINK",
      }),
    ).toEqual({ move: true, reason: "CUSTOMER_ACTION" });
  });

  it("never moves a card out of CONCLUIDO for an automation or a customer action", () => {
    expect(
      decideMove({
        current: concluida,
        target: aceite,
        event: "CUSTOMER_ACCEPTED",
        actor: "CUSTOMER_LINK",
      }),
    ).toEqual({ move: false, reason: "CLOSED" });
    expect(
      decideMove({
        current: concluida,
        target: emViagem,
        event: "TRIP_STARTED",
        actor: "AUTOMATIC",
      }),
    ).toEqual({ move: false, reason: "CLOSED" });
  });

  it("reports NO_TARGET when the event has no automation target, for every actor", () => {
    for (const actor of ["AUTOMATIC", "CUSTOMER_LINK"] as const) {
      expect(
        decideMove({ current: novo, target: null, event: "TRIP_DOCS_PUBLISHED", actor }),
      ).toEqual({ move: false, reason: "NO_TARGET" });
    }
  });

  it("lets a quote that is sent again move a card back from EM_TRABALHO to the send stage (RESEND)", () => {
    expect(
      decideMove({
        current: reformular,
        target: proposta,
        event: "QUOTE_SENT",
        actor: "AUTOMATIC",
      }),
    ).toEqual({ move: true, reason: "RESEND" });
  });

  it("does not move backwards for any other event from EM_TRABALHO, nor for a send from a later stage", () => {
    expect(
      decideMove({ current: reformular, target: novo, event: "QUOTE_CREATED", actor: "AUTOMATIC" }),
    ).toEqual({ move: false, reason: "BACKWARD_BLOCKED" });
    expect(
      decideMove({ current: aceite, target: proposta, event: "QUOTE_SENT", actor: "AUTOMATIC" }),
    ).toEqual({ move: false, reason: "BACKWARD_BLOCKED" });
  });
});

/** An in-memory store with the same CAS semantics as sales.move_lead_stage. */
const fakeStore = (options: {
  stageId: string;
  lockVersion?: bigint;
  depositReceivedAt?: string | null;
  travellers?: boolean;
  targets?: Partial<Record<PipelineEvent, PipelineStageRecord | null>>;
  staleTimes?: number;
  firstOperational?: PipelineStageRecord | null;
  tripLead?: OpaqueId | null;
  reservationsConfirmed?: boolean;
}) => {
  const state = {
    stageId: options.stageId,
    lockVersion: options.lockVersion ?? 1n,
    depositReceivedAt: options.depositReceivedAt ?? null,
    moves: [] as { toStageId: string; reason: string | null }[],
    staleRemaining: options.staleTimes ?? 0,
  };
  const stages: Record<string, PipelineStageRecord> = {
    [novo.stageId]: novo,
    [proposta.stageId]: proposta,
    [reformular.stageId]: reformular,
    [aceite.stageId]: aceite,
    [semResposta.stageId]: semResposta,
    [aguarda.stageId]: aguarda,
    [emViagem.stageId]: emViagem,
    [concluida.stageId]: concluida,
  };
  const store: PipelineStore = {
    async readLead(): Promise<PipelineLeadRecord | null> {
      const current = stages[state.stageId];
      if (current === undefined) return null;
      return {
        leadId,
        agencyId,
        stage: current,
        lockVersion: state.lockVersion,
        depositReceivedAt: state.depositReceivedAt,
      };
    },
    async readAutomationTarget(_agency, event) {
      if (options.targets !== undefined && event in options.targets) {
        return options.targets[event] ?? null;
      }
      return null;
    },
    async readFirstOperationalStage() {
      return options.firstOperational === undefined ? aguarda : options.firstOperational;
    },
    async moveStage(input) {
      if (state.staleRemaining > 0) {
        state.staleRemaining -= 1;
        state.lockVersion += 1n;
        return "STALE";
      }
      if (input.expectedLockVersion !== state.lockVersion) return "STALE";
      state.moves.push({ toStageId: input.toStageId, reason: input.reason });
      state.stageId = input.toStageId;
      state.lockVersion += 1n;
      return "MOVED";
    },
    async recordDepositReceived(_agency, _lead, expectedLockVersion) {
      if (expectedLockVersion !== state.lockVersion) return "STALE";
      if (state.depositReceivedAt !== null) return "ALREADY_RECORDED";
      state.depositReceivedAt = "2027-01-02T10:00:00.000Z";
      state.lockVersion += 1n;
      return "RECORDED";
    },
    async travellerDataComplete() {
      return options.travellers ?? false;
    },
    async readLeadForTrip() {
      return options.tripLead ?? null;
    },
    async tripReservationsConfirmed() {
      return options.reservationsConfirmed ?? false;
    },
  };
  return { store, state };
};

describe("createPipelinePort", () => {
  it("applies an automation to the target stage with the lock version it read", async () => {
    const { store, state } = fakeStore({
      stageId: novo.stageId,
      targets: { QUOTE_CREATED: stage("s-orc", 2, "EM_TRABALHO") },
    });
    const port = createPipelinePort(store, agencyId);
    const outcome = await port.applyEvent(leadId, "QUOTE_CREATED", "AUTOMATIC");
    expect(outcome).toEqual({ moved: true, reason: "FORWARD", toStageId: "s-orc" });
    expect(state.moves).toEqual([{ toStageId: "s-orc", reason: "QUOTE_CREATED" }]);
  });

  it("does not call the store when the event has no target", async () => {
    const { store, state } = fakeStore({
      stageId: novo.stageId,
      targets: { TRIP_DOCS_PUBLISHED: null },
    });
    const port = createPipelinePort(store, agencyId);
    expect(await port.applyEvent(leadId, "TRIP_DOCS_PUBLISHED", "AUTOMATIC")).toEqual({
      moved: false,
      reason: "NO_TARGET",
      toStageId: null,
    });
    expect(state.moves).toEqual([]);
  });

  it("retries a stale move with a fresh read, and gives up with a conflict after repeated staleness", async () => {
    const once = fakeStore({
      stageId: novo.stageId,
      staleTimes: 1,
      targets: { QUOTE_SENT: proposta },
    });
    expect(
      await createPipelinePort(once.store, agencyId).applyEvent(leadId, "QUOTE_SENT", "AUTOMATIC"),
    ).toMatchObject({
      moved: true,
      toStageId: proposta.stageId,
    });

    const always = fakeStore({
      stageId: novo.stageId,
      staleTimes: 10,
      targets: { QUOTE_SENT: proposta },
    });
    await expect(
      createPipelinePort(always.store, agencyId).applyEvent(leadId, "QUOTE_SENT", "AUTOMATIC"),
    ).rejects.toBeInstanceOf(PipelineConflictError);
  });

  it("keeps a late customer acceptance out of CONCLUIDO", async () => {
    const { store, state } = fakeStore({
      stageId: concluida.stageId,
      targets: { CUSTOMER_ACCEPTED: aceite },
    });
    expect(
      await createPipelinePort(store, agencyId).applyEvent(
        leadId,
        "CUSTOMER_ACCEPTED",
        "CUSTOMER_LINK",
      ),
    ).toEqual({ moved: false, reason: "CLOSED", toStageId: null });
    expect(state.stageId).toBe(concluida.stageId);
  });

  it("moves to the requested changes stage from a customer request, with the note as history reason", async () => {
    const { store, state } = fakeStore({
      stageId: proposta.stageId,
      targets: { CUSTOMER_REQUESTED_CHANGES: reformular },
    });
    const outcome = await createPipelinePort(store, agencyId).onCustomerRequestedChanges(
      leadId,
      "Trocar o hotel",
    );
    expect(outcome).toMatchObject({ moved: true, reason: "CUSTOMER_ACTION" });
    expect(state.moves).toEqual([
      { toStageId: reformular.stageId, reason: "CUSTOMER_REQUESTED_CHANGES: Trocar o hotel" },
    ]);
  });

  it("keeps READY_FOR_BOOKING pending until the deposit is received AND traveller data is complete", async () => {
    const noDeposit = fakeStore({
      stageId: aceite.stageId,
      travellers: true,
      targets: { READY_FOR_BOOKING: aguarda },
    });
    expect(
      await createPipelinePort(noDeposit.store, agencyId).applyEvent(
        leadId,
        "READY_FOR_BOOKING",
        "AUTOMATIC",
      ),
    ).toEqual({ moved: false, reason: "PREREQUISITES_PENDING", toStageId: null });

    // Traveller data is not captured until Task 10, so the rule stays closed even after a deposit.
    const depositOnly = fakeStore({
      stageId: aceite.stageId,
      depositReceivedAt: "2027-01-02T10:00:00.000Z",
      travellers: false,
      targets: { READY_FOR_BOOKING: aguarda },
    });
    expect(
      await createPipelinePort(depositOnly.store, agencyId).applyEvent(
        leadId,
        "READY_FOR_BOOKING",
        "AUTOMATIC",
      ),
    ).toEqual({ moved: false, reason: "PREREQUISITES_PENDING", toStageId: null });
    expect(depositOnly.state.stageId).toBe(aceite.stageId);

    const ready = fakeStore({
      stageId: aceite.stageId,
      depositReceivedAt: "2027-01-02T10:00:00.000Z",
      travellers: true,
      targets: { READY_FOR_BOOKING: aguarda },
    });
    expect(
      await createPipelinePort(ready.store, agencyId).applyEvent(
        leadId,
        "READY_FOR_BOOKING",
        "AUTOMATIC",
      ),
    ).toMatchObject({ moved: true, toStageId: aguarda.stageId });
  });

  it("marks a deposit and evaluates READY_FOR_BOOKING in the same port call", async () => {
    const { store, state } = fakeStore({
      stageId: aceite.stageId,
      travellers: false,
      targets: { READY_FOR_BOOKING: aguarda },
    });
    const port = createPipelinePort(store, agencyId);
    expect(await port.markDepositReceived(leadId)).toEqual({
      moved: false,
      reason: "PREREQUISITES_PENDING",
      toStageId: null,
    });
    expect(state.depositReceivedAt).not.toBeNull();
    expect(state.stageId).toBe(aceite.stageId);
  });

  it("moves an accepted lead to the first operational stage after a trip is created, and nothing else", async () => {
    const accepted = fakeStore({ stageId: aceite.stageId, firstOperational: aguarda });
    expect(
      await createPipelinePort(accepted.store, agencyId).enterOperationalStage(leadId),
    ).toMatchObject({
      moved: true,
      toStageId: aguarda.stageId,
    });
    expect(accepted.state.moves).toEqual([{ toStageId: aguarda.stageId, reason: "TRIP_CREATED" }]);

    const other = fakeStore({ stageId: proposta.stageId, firstOperational: aguarda });
    expect(await createPipelinePort(other.store, agencyId).enterOperationalStage(leadId)).toEqual({
      moved: false,
      reason: "BACKWARD_BLOCKED",
      toStageId: null,
    });
    expect(other.state.moves).toEqual([]);
  });
});

describe("reservation hook", () => {
  const tripId = asOpaqueId("abcdef12-3456-7abc-8def-000000000009");

  it("does nothing for a trip without a quote-linked Lead", async () => {
    const { store, state } = fakeStore({
      stageId: aguarda.stageId,
      targets: { RESERVATIONS_CONFIRMED: emViagem },
    });
    expect(await createPipelinePort(store, agencyId).onReservationsChanged(tripId)).toEqual({
      moved: false,
      reason: "NO_TARGET",
      toStageId: null,
    });
    expect(state.moves).toEqual([]);
  });

  it("waits until every reservation is confirmed, then applies RESERVATIONS_CONFIRMED forward-only", async () => {
    const waiting = fakeStore({
      stageId: aguarda.stageId,
      tripLead: leadId,
      reservationsConfirmed: false,
      targets: { RESERVATIONS_CONFIRMED: emViagem },
    });
    expect(await createPipelinePort(waiting.store, agencyId).onReservationsChanged(tripId)).toEqual(
      {
        moved: false,
        reason: "PREREQUISITES_PENDING",
        toStageId: null,
      },
    );

    const confirmed = fakeStore({
      stageId: aguarda.stageId,
      tripLead: leadId,
      reservationsConfirmed: true,
      targets: { RESERVATIONS_CONFIRMED: emViagem },
    });
    expect(
      await createPipelinePort(confirmed.store, agencyId).onReservationsChanged(tripId),
    ).toMatchObject({
      moved: true,
      toStageId: emViagem.stageId,
    });
    expect(confirmed.state.moves).toEqual([
      { toStageId: emViagem.stageId, reason: "RESERVATIONS_CONFIRMED" },
    ]);
  });
});

describe("settleEach", () => {
  it("keeps going after a failing item and counts both outcomes", async () => {
    const seen: string[] = [];
    const result = await settleEach(["a", "b", "c"], async (item) => {
      seen.push(item);
      if (item === "b") throw new Error("one lead failed");
    });
    expect(seen).toEqual(["a", "b", "c"]);
    expect(result).toEqual({ succeeded: 2, failed: 1 });
  });
});
