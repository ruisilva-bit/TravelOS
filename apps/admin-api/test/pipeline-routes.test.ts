import { describe, expect, it, vi } from "vitest";
import {
  asOpaqueId,
  LeadNotFoundError,
  PipelineInvalidLostReasonError,
  PipelineInvalidStageError,
  PipelineLastOfTypeError,
  PipelineLostReasonNotFoundError,
  PipelineNoTargetError,
  PipelineStageInUseError,
  PipelineStageNotFoundError,
  PipelineStaleError,
  StaffAuthorizationError,
  type PipelineBoard,
  type PipelineLostReasonView,
  type PipelineStageView,
  type StaffPipelineOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";
import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const leadId = asOpaqueId("00000000-0000-7000-8000-000000000010");
const stageId = asOpaqueId("00000000-0000-7000-8000-000000000011");
const otherStageId = asOpaqueId("00000000-0000-7000-8000-000000000012");
const reasonId = asOpaqueId("00000000-0000-7000-8000-000000000013");
const cookie = "session=opaque";

const stage = (overrides: Partial<PipelineStageView> = {}): PipelineStageView => ({
  id: stageId,
  name: "Novo pedido",
  color: "#2563eb",
  position: 1,
  type: "NOVO",
  archived: false,
  lockVersion: 1n,
  ...overrides,
});

const reason = (overrides: Partial<PipelineLostReasonView> = {}): PipelineLostReasonView => ({
  id: reasonId,
  label: "Preço",
  position: 1,
  archived: false,
  lockVersion: 1n,
  ...overrides,
});

const boardFixture = (): PipelineBoard => ({
  stages: [stage()],
  leads: [
    {
      id: leadId,
      displayName: "Marta Quintela",
      stageId,
      tags: ["VIP"],
      lockVersion: 3n,
      stageChangedAt: "2026-11-20T10:00:00.000Z",
      depositReceivedAt: null,
      lostReasonId: null,
      intakeChannel: "WEBSITE",
      customerName: "Quintela Viagens Lda",
      destination: "Açores",
      startDate: "2027-03-01",
      endDate: "2027-03-08",
      valueMinor: 125_000n,
      valueCurrencyCode: "EUR",
      daysInStage: 10,
    },
  ],
  lostReasons: [reason()],
});

const makeOperations = (): {
  [Key in keyof StaffPipelineOperations]: ReturnType<typeof vi.fn>;
} => ({
  listBoard: vi.fn(),
  getLeadInfo: vi.fn(),
  listStages: vi.fn(),
  listAutomations: vi.fn(),
  moveCard: vi.fn(),
  markLost: vi.fn(),
  markDepositReceived: vi.fn(),
  markDepositNotReceived: vi.fn(),
  upsertStage: vi.fn(),
  archiveStage: vi.fn(),
  setAutomation: vi.fn(),
  listLostReasons: vi.fn(),
  upsertLostReason: vi.fn(),
  archiveLostReason: vi.fn(),
});

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const makeHarness = (pipelineOperations: StaffPipelineOperations | undefined) => {
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (path, handler) => handlers.set(`GET ${path}`, handler),
    post: (path, handler) => handlers.set(`POST ${path}`, handler),
    patch: (path, handler) => handlers.set(`PATCH ${path}`, handler),
    put: (path, handler) => handlers.set(`PUT ${path}`, handler),
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    ...(pipelineOperations === undefined ? {} : { pipelineOperations }),
  });
  const invoke = async (
    key: string,
    options: {
      readonly body?: unknown;
      readonly query?: Readonly<Record<string, string | readonly string[] | undefined>>;
      readonly params?: Readonly<Record<string, string | undefined>>;
      readonly headers?: Record<string, string | string[] | undefined>;
    } = {},
  ) => {
    const handler = handlers.get(key);
    if (handler === undefined) throw new Error(`Missing handler ${key}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      headers: new Map<string, unknown>(),
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: unknown) {
        this.headers.set(name.toLowerCase(), value);
      },
      end() {},
      json(value: unknown) {
        this.body = value;
      },
    };
    let nextError: unknown;
    handler(
      {
        method: key.split(" ")[0] ?? "GET",
        url: "/api/admin/pipeline",
        originalUrl: "/api/admin/pipeline",
        headers: options.headers ?? sessionHeaders(),
        body: options.body,
        params: options.params ?? {},
        query: options.query ?? {},
      },
      response,
      (error: unknown) => {
        nextError = error;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (nextError !== undefined) throw nextError;
    return response;
  };
  return { handlers, invoke };
};

const sessionHeaders = (extra: Record<string, string> = {}) => ({
  host: "admin.example.test",
  origin: "https://admin.example.test",
  cookie,
  ...extra,
});

const pipelineHandlerKeys = (harness: { readonly handlers: ReadonlyMap<string, unknown> }) =>
  [...harness.handlers.keys()]
    .filter(
      (key) =>
        key.includes("/api/admin/pipeline") ||
        key.includes("/move") ||
        key.includes("/lost") ||
        key.includes("/deposit-received") ||
        key.includes("/deposit-not-received"),
    )
    .toSorted();

const ready = () => {
  const operations = makeOperations();
  return { operations, harness: makeHarness(operations as unknown as StaffPipelineOperations) };
};

describe("Admin Pipeline routes", () => {
  it("registers nothing when pipeline operations are not composed", () => {
    expect(pipelineHandlerKeys(makeHarness(undefined))).toEqual([]);
  });

  it("registers exactly the documented routes", () => {
    const { harness } = ready();
    expect(pipelineHandlerKeys(harness)).toEqual(
      [
        "GET /api/admin/pipeline/board",
        "GET /api/admin/pipeline/stages",
        "PUT /api/admin/pipeline/stages",
        "POST /api/admin/pipeline/stages/:stageId/archive",
        "GET /api/admin/pipeline/automations",
        "PUT /api/admin/pipeline/automations/:event",
        "GET /api/admin/pipeline/lost-reasons",
        "PUT /api/admin/pipeline/lost-reasons",
        "POST /api/admin/pipeline/lost-reasons/:reasonId/archive",
        "POST /api/admin/leads/:leadId/move",
        "POST /api/admin/leads/:leadId/lost",
        "POST /api/admin/leads/:leadId/deposit-received",
        "POST /api/admin/leads/:leadId/deposit-not-received",
      ].toSorted(),
    );
  });

  describe("GET /api/admin/pipeline/board", () => {
    it("groups the Leads into their stage columns with card fields and passes the filters", async () => {
      const { operations, harness } = ready();
      operations.listBoard.mockResolvedValue(boardFixture());
      const response = await harness.invoke("GET /api/admin/pipeline/board", {
        query: { q: "Açores", tag: "VIP" },
      });
      expect(response.statusCode).toBe(200);
      expect(operations.listBoard).toHaveBeenCalledWith(cookie, {
        stageId: null,
        search: "Açores",
        tag: "VIP",
      });
      expect(response.body).toEqual({
        stages: [
          {
            id: stageId,
            name: "Novo pedido",
            color: "#2563eb",
            type: "NOVO",
            position: 1,
            archived: false,
            cards: [
              {
                leadId,
                customerName: "Quintela Viagens Lda",
                destination: "Açores",
                startDate: "2027-03-01",
                endDate: "2027-03-08",
                valueMinor: "125000",
                valueCurrencyCode: "EUR",
                daysInStage: 10,
                tags: ["VIP"],
                lockVersion: "3",
              },
            ],
          },
        ],
      });
      expect(response.headers.get("cache-control")).toContain("no-store");
    });

    it("uses null filters when none are given and returns empty cards for an empty stage", async () => {
      const { operations, harness } = ready();
      operations.listBoard.mockResolvedValue({ stages: [stage()], leads: [], lostReasons: [] });
      const response = await harness.invoke("GET /api/admin/pipeline/board");
      expect(operations.listBoard).toHaveBeenCalledWith(cookie, {
        stageId: null,
        search: null,
        tag: null,
      });
      expect(response.body).toMatchObject({ stages: [{ id: stageId, cards: [] }] });
    });

    it("rejects unknown query keys, empty or oversized filters with 400", async () => {
      const { operations, harness } = ready();
      for (const query of [
        { unknown: "x" },
        { q: "" },
        { q: "x".repeat(101) },
        { tag: "x".repeat(61) },
      ]) {
        const response = await harness.invoke("GET /api/admin/pipeline/board", { query });
        expect(response.statusCode, JSON.stringify(query)).toBe(400);
      }
      expect(operations.listBoard).not.toHaveBeenCalled();
    });

    it("maps a permission denial to 403 without a body", async () => {
      const { operations, harness } = ready();
      operations.listBoard.mockRejectedValueOnce(new StaffAuthorizationError("FORBIDDEN"));
      const response = await harness.invoke("GET /api/admin/pipeline/board");
      expect(response.statusCode).toBe(403);
      expect(response.body).toBeUndefined();
    });

    it("rejects a wrong Host before any use case runs", async () => {
      const { operations, harness } = ready();
      const response = await harness.invoke("GET /api/admin/pipeline/board", {
        headers: sessionHeaders({ host: "other.example.test" }),
      });
      expect(response.statusCode).toBe(404);
      expect(operations.listBoard).not.toHaveBeenCalled();
    });
  });

  describe("card moves", () => {
    it("moves a Lead with its expected lock version and returns 200", async () => {
      const { operations, harness } = ready();
      operations.moveCard.mockResolvedValue(undefined);
      const response = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        body: { toStageId: otherStageId, expectedLockVersion: "3" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ ok: true });
      expect(operations.moveCard).toHaveBeenCalledWith(cookie, leadId, {
        expectedLockVersion: 3n,
        toStageId: otherStageId,
      });
    });

    it("maps a stale card to 409 STALE and an invalid target stage to 422 INVALID_STAGE", async () => {
      const { operations, harness } = ready();
      operations.moveCard.mockRejectedValueOnce(new PipelineStaleError());
      const stale = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        body: { toStageId: otherStageId, expectedLockVersion: "3" },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.body).toEqual({ error: "STALE" });

      operations.moveCard.mockRejectedValueOnce(new PipelineInvalidStageError());
      const invalid = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        body: { toStageId: otherStageId, expectedLockVersion: "3" },
      });
      expect(invalid.statusCode).toBe(422);
      expect(invalid.body).toEqual({ error: "INVALID_STAGE" });
    });

    it("maps an unknown Lead to 404 and rejects a missing lock version with 400", async () => {
      const { operations, harness } = ready();
      operations.moveCard.mockRejectedValueOnce(new LeadNotFoundError());
      const missing = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        body: { toStageId: otherStageId, expectedLockVersion: "3" },
      });
      expect(missing.statusCode).toBe(404);

      const bad = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        body: { toStageId: otherStageId },
      });
      expect(bad.statusCode).toBe(400);
      expect(operations.moveCard).toHaveBeenCalledTimes(1);
    });

    it("rejects a cross-origin move before any use case runs", async () => {
      const { operations, harness } = ready();
      const response = await harness.invoke("POST /api/admin/leads/:leadId/move", {
        params: { leadId },
        headers: sessionHeaders({ origin: "https://evil.example.test" }),
        body: { toStageId: otherStageId, expectedLockVersion: "3" },
      });
      expect(response.statusCode).toBe(403);
      expect(operations.moveCard).not.toHaveBeenCalled();
    });
  });

  describe("lost and deposit", () => {
    it("marks a Lead lost with its reason, note and expected version", async () => {
      const { operations, harness } = ready();
      operations.markLost.mockResolvedValue(undefined);
      const response = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body: { lostReasonId: reasonId, expectedLockVersion: "2", note: "Foi com a concorrência" },
      });
      expect(response.statusCode).toBe(200);
      expect(operations.markLost).toHaveBeenCalledWith(cookie, leadId, {
        expectedLockVersion: 2n,
        lostReasonId: reasonId,
        note: "Foi com a concorrência",
      });
    });

    it("maps an invalid reason and a missing lost target to 422, and a stale Lead to 409", async () => {
      const { operations, harness } = ready();
      const body = { lostReasonId: reasonId, expectedLockVersion: "2" };
      operations.markLost.mockRejectedValueOnce(new PipelineInvalidLostReasonError());
      const invalid = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body,
      });
      expect(invalid.statusCode).toBe(422);
      expect(invalid.body).toEqual({ error: "INVALID_LOST_REASON" });

      operations.markLost.mockRejectedValueOnce(new PipelineNoTargetError());
      const noTarget = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body,
      });
      expect(noTarget.statusCode).toBe(422);
      expect(noTarget.body).toEqual({ error: "NO_TARGET" });

      operations.markLost.mockRejectedValueOnce(new PipelineStaleError());
      const stale = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body,
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.body).toEqual({ error: "STALE" });
    });

    it("rejects a note longer than 500 characters and a missing reason", async () => {
      const { operations, harness } = ready();
      const long = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body: { lostReasonId: reasonId, expectedLockVersion: "2", note: "x".repeat(501) },
      });
      expect(long.statusCode).toBe(400);
      const missing = await harness.invoke("POST /api/admin/leads/:leadId/lost", {
        params: { leadId },
        body: { expectedLockVersion: "2" },
      });
      expect(missing.statusCode).toBe(400);
      expect(operations.markLost).not.toHaveBeenCalled();
    });

    it("records a deposit and maps a stale Lead to 409", async () => {
      const { operations, harness } = ready();
      operations.markDepositReceived.mockResolvedValueOnce(undefined);
      const ok = await harness.invoke("POST /api/admin/leads/:leadId/deposit-received", {
        params: { leadId },
      });
      expect(ok.statusCode).toBe(200);
      expect(operations.markDepositReceived).toHaveBeenCalledWith(cookie, leadId);

      operations.markDepositReceived.mockRejectedValueOnce(new PipelineStaleError());
      const stale = await harness.invoke("POST /api/admin/leads/:leadId/deposit-received", {
        params: { leadId },
      });
      expect(stale.statusCode).toBe(409);
    });

    it("clears the deposit mark through deposit-not-received", async () => {
      const { operations, harness } = ready();
      operations.markDepositNotReceived.mockResolvedValueOnce(undefined);
      const ok = await harness.invoke("POST /api/admin/leads/:leadId/deposit-not-received", {
        params: { leadId },
      });
      expect(ok.statusCode).toBe(200);
      expect(operations.markDepositNotReceived).toHaveBeenCalledWith(cookie, leadId);
    });
  });

  describe("stage configuration", () => {
    it("lists every stage with its lock version as a string", async () => {
      const { operations, harness } = ready();
      operations.listStages.mockResolvedValue([stage({ archived: true, lockVersion: 4n })]);
      const response = await harness.invoke("GET /api/admin/pipeline/stages");
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        stages: [
          {
            id: stageId,
            name: "Novo pedido",
            color: "#2563eb",
            position: 1,
            type: "NOVO",
            archived: true,
            lockVersion: "4",
          },
        ],
      });
    });

    it("creates a stage with a server-generated UUIDv7 when no id is sent", async () => {
      const { operations, harness } = ready();
      operations.upsertStage.mockResolvedValue(undefined);
      const response = await harness.invoke("PUT /api/admin/pipeline/stages", {
        body: {
          stageId: null,
          expectedLockVersion: null,
          name: "Reservas",
          color: "#0891b2",
          position: 5,
          type: "EM_OPERACAO",
        },
      });
      expect(response.statusCode).toBe(200);
      const created = (response.body as { id: string }).id;
      expect(created).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
      );
      expect(operations.upsertStage).toHaveBeenCalledWith(cookie, {
        stageId: created,
        expectedLockVersion: null,
        name: "Reservas",
        color: "#0891b2",
        position: 5,
        type: "EM_OPERACAO",
      });
    });

    it("updates a stage with its expected lock version", async () => {
      const { operations, harness } = ready();
      operations.upsertStage.mockResolvedValue(undefined);
      const response = await harness.invoke("PUT /api/admin/pipeline/stages", {
        body: {
          stageId,
          expectedLockVersion: "2",
          name: "Novo",
          color: "#2563eb",
          position: 1,
          type: "NOVO",
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({ id: stageId });
      expect(operations.upsertStage).toHaveBeenCalledWith(cookie, {
        stageId,
        expectedLockVersion: 2n,
        name: "Novo",
        color: "#2563eb",
        position: 1,
        type: "NOVO",
      });
    });

    it("maps stale, missing and last-of-type stage writes to 409, 404 and 409", async () => {
      const { operations, harness } = ready();
      const body = {
        stageId,
        expectedLockVersion: "2",
        name: "Novo",
        color: "#2563eb",
        position: 1,
        type: "NOVO",
      };
      operations.upsertStage.mockRejectedValueOnce(new PipelineStaleError());
      expect((await harness.invoke("PUT /api/admin/pipeline/stages", { body })).statusCode).toBe(
        409,
      );
      operations.upsertStage.mockRejectedValueOnce(new PipelineStageNotFoundError());
      expect((await harness.invoke("PUT /api/admin/pipeline/stages", { body })).statusCode).toBe(
        404,
      );
      operations.upsertStage.mockRejectedValueOnce(new PipelineLastOfTypeError());
      const lastOfType = await harness.invoke("PUT /api/admin/pipeline/stages", { body });
      expect(lastOfType.statusCode).toBe(409);
      expect(lastOfType.body).toEqual({ error: "LAST_OF_TYPE" });
    });

    it("rejects a stage whose id and lock version disagree about creation, a bad colour or type", async () => {
      const { operations, harness } = ready();
      const base = {
        stageId,
        expectedLockVersion: "2",
        name: "Novo",
        color: "#2563eb",
        position: 1,
        type: "NOVO",
      };
      const invalid = [
        { ...base, expectedLockVersion: null },
        { ...base, stageId: null },
        { ...base, color: "blue" },
        { ...base, type: "UNKNOWN" },
        { ...base, position: 0 },
        { ...base, extra: true },
      ];
      for (const body of invalid) {
        const response = await harness.invoke("PUT /api/admin/pipeline/stages", { body });
        expect(response.statusCode, JSON.stringify(body)).toBe(400);
      }
      expect(operations.upsertStage).not.toHaveBeenCalled();
    });

    it("archives a stage and maps each protected refusal to 409 with its code", async () => {
      const { operations, harness } = ready();
      const path = "POST /api/admin/pipeline/stages/:stageId/archive";
      operations.archiveStage.mockResolvedValueOnce(undefined);
      const ok = await harness.invoke(path, { params: { stageId } });
      expect(ok.statusCode).toBe(200);
      expect(ok.body).toEqual({ ok: true });

      operations.archiveStage.mockRejectedValueOnce(new PipelineStageInUseError("LEADS"));
      const inUse = await harness.invoke(path, { params: { stageId } });
      expect(inUse.statusCode).toBe(409);
      expect(inUse.body).toEqual({ error: "IN_USE" });

      operations.archiveStage.mockRejectedValueOnce(new PipelineStageInUseError("AUTOMATION"));
      const target = await harness.invoke(path, { params: { stageId } });
      expect(target.statusCode).toBe(409);
      expect(target.body).toEqual({ error: "AUTOMATION_TARGET" });

      operations.archiveStage.mockRejectedValueOnce(new PipelineLastOfTypeError());
      const last = await harness.invoke(path, { params: { stageId } });
      expect(last.statusCode).toBe(409);
      expect(last.body).toEqual({ error: "LAST_OF_TYPE" });
    });
  });

  describe("automations", () => {
    it("lists each event with its target stage or null", async () => {
      const { operations, harness } = ready();
      operations.listAutomations.mockResolvedValue([
        { event: "QUOTE_SENT", stageId },
        { event: "TRIP_DOCS_PUBLISHED", stageId: null },
      ]);
      const response = await harness.invoke("GET /api/admin/pipeline/automations");
      expect(response.statusCode).toBe(200);
      expect(response.body).toEqual({
        automations: [
          { event: "QUOTE_SENT", stageId },
          { event: "TRIP_DOCS_PUBLISHED", stageId: null },
        ],
      });
    });

    it("sets and clears an automation target", async () => {
      const { operations, harness } = ready();
      operations.setAutomation.mockResolvedValue(undefined);
      const path = "PUT /api/admin/pipeline/automations/:event";
      const set = await harness.invoke(path, {
        params: { event: "QUOTE_SENT" },
        body: { stageId },
      });
      expect(set.statusCode).toBe(200);
      expect(operations.setAutomation).toHaveBeenCalledWith(cookie, "QUOTE_SENT", stageId);

      const cleared = await harness.invoke(path, {
        params: { event: "QUOTE_SENT" },
        body: { stageId: null },
      });
      expect(cleared.statusCode).toBe(200);
      expect(operations.setAutomation).toHaveBeenLastCalledWith(cookie, "QUOTE_SENT", null);
    });

    it("rejects an unknown event with 400 and maps an invalid stage to 422", async () => {
      const { operations, harness } = ready();
      const path = "PUT /api/admin/pipeline/automations/:event";
      const unknown = await harness.invoke(path, {
        params: { event: "NOT_AN_EVENT" },
        body: { stageId },
      });
      expect(unknown.statusCode).toBe(400);

      operations.setAutomation.mockRejectedValueOnce(new PipelineInvalidStageError());
      const invalid = await harness.invoke(path, {
        params: { event: "QUOTE_SENT" },
        body: { stageId },
      });
      expect(invalid.statusCode).toBe(422);
      expect(invalid.body).toEqual({ error: "INVALID_STAGE" });
    });
  });

  describe("lost reasons", () => {
    it("lists lost reasons with lock versions as strings", async () => {
      const { operations, harness } = ready();
      operations.listLostReasons.mockResolvedValue([reason({ lockVersion: 2n })]);
      const response = await harness.invoke("GET /api/admin/pipeline/lost-reasons");
      expect(response.body).toEqual({
        reasons: [{ id: reasonId, label: "Preço", position: 1, archived: false, lockVersion: "2" }],
      });
    });

    it("creates a reason with a generated id and updates one with its lock version", async () => {
      const { operations, harness } = ready();
      operations.upsertLostReason.mockResolvedValue(undefined);
      const created = await harness.invoke("PUT /api/admin/pipeline/lost-reasons", {
        body: { reasonId: null, expectedLockVersion: null, label: "Orçamento", position: 6 },
      });
      expect(created.statusCode).toBe(200);
      const id = (created.body as { id: string }).id;
      expect(operations.upsertLostReason).toHaveBeenLastCalledWith(cookie, {
        reasonId: id,
        expectedLockVersion: null,
        label: "Orçamento",
        position: 6,
      });

      const updated = await harness.invoke("PUT /api/admin/pipeline/lost-reasons", {
        body: { reasonId, expectedLockVersion: "1", label: "Preço", position: 1 },
      });
      expect(updated.statusCode).toBe(200);
      expect(operations.upsertLostReason).toHaveBeenLastCalledWith(cookie, {
        reasonId,
        expectedLockVersion: 1n,
        label: "Preço",
        position: 1,
      });
    });

    it("maps a stale or missing reason to 409 or 404, and archives with 200", async () => {
      const { operations, harness } = ready();
      const body = { reasonId, expectedLockVersion: "1", label: "Preço", position: 1 };
      operations.upsertLostReason.mockRejectedValueOnce(new PipelineStaleError());
      expect(
        (await harness.invoke("PUT /api/admin/pipeline/lost-reasons", { body })).statusCode,
      ).toBe(409);
      operations.upsertLostReason.mockRejectedValueOnce(new PipelineLostReasonNotFoundError());
      expect(
        (await harness.invoke("PUT /api/admin/pipeline/lost-reasons", { body })).statusCode,
      ).toBe(404);

      operations.archiveLostReason.mockResolvedValueOnce(undefined);
      const archived = await harness.invoke(
        "POST /api/admin/pipeline/lost-reasons/:reasonId/archive",
        {
          params: { reasonId },
        },
      );
      expect(archived.statusCode).toBe(200);
      expect(archived.body).toEqual({ ok: true });

      operations.archiveLostReason.mockRejectedValueOnce(new PipelineLostReasonNotFoundError());
      const missing = await harness.invoke(
        "POST /api/admin/pipeline/lost-reasons/:reasonId/archive",
        {
          params: { reasonId },
        },
      );
      expect(missing.statusCode).toBe(404);
    });
  });
});
