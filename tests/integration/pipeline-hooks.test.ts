import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  InputValidationError,
  OptimisticConflictError,
  PipelineLastOfTypeError,
  PipelineLostReasonNotFoundError,
  PipelineStageInUseError,
  PipelineStaleError,
  ReadyMessageConflictError,
  ReservationStateError,
  StaffAuthorizationError,
  asOpaqueId,
  hashPresentedShareToken,
  createStaffReadyMessageOperations,
  createStaffTripOperations,
  type OpaqueId,
  type StaffReadyMessageOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import {
  createPostgresPersistence,
  createPostgresPipelineHooks,
  createPostgresPipelineJobPort,
  createPostgresPublicQuoteOperations,
  createPostgresQuoteExpiryPort,
  createPostgresReadyMessageRepository,
  createPostgresStaffPipelineOperations,
  createPostgresStaffQuoteOperations,
  createShareTokenCrypto,
  createStaffAccessRepository,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import { createOperationalSliceRepository } from "../../packages/database/src/trip-operations/operational-slice-repository.js";
import { createUuidV7 } from "../../packages/database/src/uuidv7.js";
import {
  createOwnerClient,
  createStaff,
  host,
  port,
  registrySessionResolver,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  primaryStaffFixture,
  queryAs,
  queryAsOwner,
  queryErrorCode,
  setupTripFixtures,
  sqlLiteral,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

const WORKER = "travelos_worker";
const agency = sqlLiteral(agencyId);
const agencyOpaque = asOpaqueId(agencyId as string);

/** Seeds a Lead with a Customer, so a quote can be created for it. The trigger puts it in Novo pedido. */
const seedLead = async (customerId: string): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                 "state", "lockVersion", "customerId")
     VALUES ('${id}'::uuid, ${agency}::uuid, 'WEBSITE', 'Rui', 'Pipeline', 'OPEN', 1, '${customerId}'::uuid)`,
  );
  return id;
};

/** A Customer with a primary traveller, which trip conversion requires. */
const seedCustomer = async (displayName: string): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
     VALUES ('${id}'::uuid, ${agency}::uuid, ${sqlLiteral(displayName)})`,
  );
  const personId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."person" ("id", "agencyId", "givenName", "familyName", "email")
     VALUES ('${personId}'::uuid, ${agency}::uuid, ${sqlLiteral(displayName.split(" ")[0] ?? "Ana")}, 'Pipeline', 'pipeline@example.test')`,
  );
  await queryAsOwner(
    `INSERT INTO "crm"."customer_person" ("agencyId", "customerId", "personId", "role", "isPrimary")
     VALUES (${agency}::uuid, '${id}'::uuid, '${personId}'::uuid, 'PRIMARY_CONTACT', true)`,
  );
  return id;
};

const stageNameOf = async (leadId: string): Promise<string | undefined> =>
  (
    await queryAsOwner<{ name: string }>(
      `SELECT stage.name FROM sales.lead AS lead
         JOIN sales.pipeline_stage AS stage ON stage.id = lead."stageId"
        WHERE lead.id = '${leadId}'::uuid`,
    )
  )[0]?.name;

const lockOfLead = async (leadId: string): Promise<bigint> => {
  const [row] = await queryAsOwner<{ lockVersion: string }>(
    `SELECT "lockVersion"::text AS "lockVersion" FROM sales.lead WHERE id = '${leadId}'::uuid`,
  );
  return BigInt(row?.lockVersion ?? "0");
};

const stageIdNamed = async (name: string): Promise<string> => {
  const [row] = await queryAsOwner<{ id: string }>(
    `SELECT id::text AS id FROM sales.pipeline_stage WHERE "agencyId" = ${agency}::uuid AND name = ${sqlLiteral(name)}`,
  );
  if (row === undefined) throw new Error(`No stage named ${name}`);
  return row.id;
};

const lostReasonIdNamed = async (label: string): Promise<string> => {
  const [row] = await queryAsOwner<{ id: string }>(
    `SELECT id::text AS id FROM sales.lost_reason WHERE "agencyId" = ${agency}::uuid AND label = ${sqlLiteral(label)}`,
  );
  if (row === undefined) throw new Error(`No lost reason ${label}`);
  return row.id;
};

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const shareTokens = createShareTokenCrypto();
let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;
let editorCookie = "";
let viewerCookie = "";
let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
let publicQuotes: ReturnType<typeof createPostgresPublicQuoteOperations>;
let pipeline: ReturnType<typeof createPostgresStaffPipelineOperations>;
let hooks: ReturnType<typeof createPostgresPipelineHooks>;
let jobs: ReturnType<typeof createPostgresPipelineJobPort>;
let expiry: ReturnType<typeof createPostgresQuoteExpiryPort>;
let tripOps: StaffTripOperations;
let messages: StaffReadyMessageOperations;
let operatorCookie = "";
let persistence: PostgresPersistence<Record<string, never>>;
let workerPersistence: PostgresPersistence<Record<string, never>>;

/** Creates a quote with one line and sends it. Returns the quote id and the public token. */
const sendQuoteFor = async (
  leadId: string,
  dates: { readonly start: string; readonly end: string },
): Promise<{ readonly quoteId: OpaqueId; readonly token: string }> => {
  const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
    destination: "Porto",
    startDate: dates.start,
    endDate: dates.end,
  });
  const view = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
    section: "BASE",
    line: {
      category: "ACCOMMODATION",
      service: "Hotel Porto",
      pvpMinor: 90000n,
      netSupplierMinor: 60000n,
    },
  });
  const sent = await quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
    expectedLockVersion: view.quote.lockVersion,
    expiresAt: null,
  });
  return { quoteId: quote.id as OpaqueId, token: sent.token };
};

beforeAll(async () => {
  await setupTripFixtures("travelos_pipeline_hooks");
  persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
  owner = await createOwnerClient(databaseName);
  const editor = await createStaff(
    owner,
    sessions,
    "pipeline-editor",
    [
      "quote.view",
      "quote.edit",
      "quote.send",
      "customer.view",
      "trip.edit",
      "sales.view",
      "sales.edit",
      "agency.manage_settings",
    ],
    // Sending a customer-visible version requires recent MFA, like share links.
    { agencyId: agencyId as string, recentMfa: true },
  );
  editorCookie = editor.cookie;
  const viewer = await createStaff(owner, sessions, "pipeline-viewer", ["sales.view"], {
    agencyId: agencyId as string,
  });
  viewerCookie = viewer.cookie;
  quotes = createPostgresStaffQuoteOperations(persistence, {
    sessionResolver,
    shareTokens,
    publicBaseUrl: "https://propostas.test",
  });
  publicQuotes = createPostgresPublicQuoteOperations(persistence, shareTokens);
  pipeline = createPostgresStaffPipelineOperations(persistence, { sessionResolver });
  hooks = createPostgresPipelineHooks(persistence);
  // The worker jobs run as the worker login, which has no privilege on the sales schema.
  workerPersistence = createPostgresPersistence({
    host,
    port,
    database: databaseName,
    user: WORKER,
    tls: { mode: "DISABLED_LOOPBACK_ONLY" },
    applicationName: "worker-pipeline-hooks-test",
    maxConnections: 2,
  });
  jobs = createPostgresPipelineJobPort(workerPersistence);
  expiry = createPostgresQuoteExpiryPort(workerPersistence);

  // Confirms reservations and prepares messages: trip editing, the read permissions of a trip, and the agency.
  const operator = await createStaff(
    owner,
    sessions,
    "post-acceptance-operator",
    [
      "trip.edit",
      "trip.view",
      "reservation.view",
      "customer.view",
      "traveller.view_sensitive",
      "finance.view_costs",
      "quote.view",
      "agency.view",
      "sales.view",
      "sales.edit",
      "quote.send",
      "trip.publish",
    ],
    { agencyId: agencyId as string },
  );
  operatorCookie = operator.cookie;
  const staffAccess = createStaffAccessRepository(persistence);
  tripOps = createStaffTripOperations({
    repository: createOperationalSliceRepository(persistence),
    authorizationRepository: staffAccess,
    sessionResolver,
  });
  messages = createStaffReadyMessageOperations({
    repository: createPostgresReadyMessageRepository(persistence, {
      shareTokens: createShareTokenCrypto(),
      lanBaseUrl: "https://propostas.test",
    }),
    authorizationRepository: staffAccess,
    sessionResolver,
  });
});

afterAll(async () => {
  await workerPersistence?.destroy();
  await owner?.end();
  await teardownTripFixtures();
});

describe.sequential("pipeline hooks over PostgreSQL", () => {
  it("moves a card through create, send, accept and trip conversion", async () => {
    const customer = await seedCustomer("Marta Quintela");
    const lead = await seedLead(customer);
    expect(await stageNameOf(lead)).toBe("Novo pedido");

    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Porto",
      startDate: "2027-05-01",
      endDate: "2027-05-03",
    });
    expect(await stageNameOf(lead)).toBe("Em orçamentação");

    const view = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Porto",
        pvpMinor: 90000n,
        netSupplierMinor: 60000n,
      },
    });
    const sent = await quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
      expectedLockVersion: view.quote.lockVersion,
      expiresAt: null,
    });
    expect(await stageNameOf(lead)).toBe("Proposta enviada");

    // Accepting creates the trip in the same transaction and moves the card on to the operational stage.
    expect(await publicQuotes.acceptPublicQuote(sent.token, "Marta Quintela")).toBe("ACCEPTED");
    const tripId = await tripOfQuote(quote.id);
    expect(tripId).not.toBeNull();
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");

    // Converting again changes nothing and reports the trip that already exists.
    expect(await quotes.convertToTrip(editorCookie, quote.id as OpaqueId)).toEqual({
      tripId,
      created: false,
    });
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");
  });

  it("keeps a late acceptance in Concluída after the card was dragged there", async () => {
    const lead = await seedLead(await seedCustomer("Late Accept"));
    const { token } = await sendQuoteFor(lead, { start: "2027-05-01", end: "2027-05-03" });
    expect(await stageNameOf(lead)).toBe("Proposta enviada");

    await pipeline.moveCard(editorCookie, asOpaqueId(lead), {
      expectedLockVersion: await lockOfLead(lead),
      toStageId: asOpaqueId(await stageIdNamed("Concluída")),
    });
    expect(await stageNameOf(lead)).toBe("Concluída");

    expect(await publicQuotes.acceptPublicQuote(token, "Late Accept")).toBe("ACCEPTED");
    expect(await stageNameOf(lead)).toBe("Concluída");
  });

  it("moves an expired SENT quote's Lead to Sem resposta", async () => {
    const lead = await seedLead(await seedCustomer("Expira Quotes"));
    // A quote whose validity ended in the past: the owner seeds it and the CAS function sends it.
    const quoteId = createUuidV7();
    await queryAsOwner(
      `INSERT INTO "sales"."quote" ("id", "agencyId", "customerId", "leadId", "number", "title", "startDate",
                                    "endDate", "validUntil", "createdByStaffPrincipalId")
       SELECT '${quoteId}'::uuid, ${agency}::uuid, lead."customerId", lead.id, 'ORC-2026-9301', 'Expirado',
              '2026-11-20'::date, '2026-11-22'::date,
              '2026-10-01'::date, ${sqlLiteral(primaryStaffFixture.staffPrincipalId)}
         FROM sales.lead AS lead WHERE lead.id = '${lead}'::uuid`,
    );
    const [sent] = await queryAsOwner<{ result: string }>(
      `SELECT sales.set_quote_state(${agency}::uuid, '${quoteId}'::uuid,
                                    (SELECT "lockVersion" FROM sales.quote WHERE id = '${quoteId}'::uuid),
                                    ARRAY['DRAFT']::text[], 'SENT') AS result`,
    );
    expect(sent?.result).toBe("UPDATED");
    expect(await stageNameOf(lead)).toBe("Novo pedido");

    expect(await expiry.expireQuotes()).toBeGreaterThanOrEqual(1);
    const [state] = await queryAsOwner<{ state: string }>(
      `SELECT state FROM sales.quote WHERE id = '${quoteId}'::uuid`,
    );
    expect(state?.state).toBe("EXPIRED");
    expect(await stageNameOf(lead)).toBe("Sem resposta");
  });

  it("applies a customer's request for changes, and lets it move a card backwards", async () => {
    const lead = await seedLead(await seedCustomer("Pedido Mudanca"));
    await hooks.withPipeline(agencyOpaque, (port) =>
      port.onCustomerRequestedChanges(asOpaqueId(lead), "Trocar o hotel"),
    );
    expect(await stageNameOf(lead)).toBe("A reformular");

    await pipeline.moveCard(editorCookie, asOpaqueId(lead), {
      expectedLockVersion: await lockOfLead(lead),
      toStageId: asOpaqueId(await stageIdNamed("Aceite")),
    });
    await hooks.withPipeline(agencyOpaque, (port) =>
      port.onCustomerRequestedChanges(asOpaqueId(lead), null),
    );
    expect(await stageNameOf(lead)).toBe("A reformular");
  });

  it("keeps READY_FOR_BOOKING closed while traveller data is not complete, even with a deposit", async () => {
    const lead = await seedLead(await seedCustomer("Sinal Recebido"));
    await pipeline.moveCard(editorCookie, asOpaqueId(lead), {
      expectedLockVersion: await lockOfLead(lead),
      toStageId: asOpaqueId(await stageIdNamed("Aceite")),
    });

    await pipeline.markDepositReceived(editorCookie, asOpaqueId(lead));
    const [row] = await queryAsOwner<{ deposit: boolean }>(
      `SELECT "depositReceivedAt" IS NOT NULL AS deposit FROM sales.lead WHERE id = '${lead}'::uuid`,
    );
    expect(row?.deposit).toBe(true);
    expect(await stageNameOf(lead)).toBe("Aceite");
  });

  it("marks a Lead lost with a reason, moving it to Não quer and recording the note in history", async () => {
    const lead = await seedLead(await seedCustomer("Perdido Preco"));
    const reasonId = await lostReasonIdNamed("Preço");
    await pipeline.markLost(editorCookie, asOpaqueId(lead), {
      expectedLockVersion: await lockOfLead(lead),
      lostReasonId: asOpaqueId(reasonId),
      note: "Achou caro",
    });
    expect(await stageNameOf(lead)).toBe("Não quer");
    const [history] = await queryAsOwner<{ actor: string; reason: string; lostReasonId: string }>(
      `SELECT event.actor, event.reason, lead."lostReasonId"::text AS "lostReasonId"
         FROM sales.lead_stage_event AS event
         JOIN sales.lead AS lead ON lead.id = event."leadId"
        WHERE event."leadId" = '${lead}'::uuid
        ORDER BY event.at DESC LIMIT 1`,
    );
    expect(history).toEqual({ actor: "STAFF", reason: "Achou caro", lostReasonId: reasonId });
  });

  it("lets a viewer read the board but not move a card, and refuses a stale move", async () => {
    const lead = await seedLead(await seedCustomer("Quadro Visivel"));
    const board = await pipeline.listBoard(viewerCookie, {
      stageId: null,
      search: null,
      tag: null,
    });
    expect(board.stages).toHaveLength(12);
    expect(board.leads.map((item) => item.id)).toContain(lead);

    await expect(
      pipeline.moveCard(viewerCookie, asOpaqueId(lead), {
        expectedLockVersion: await lockOfLead(lead),
        toStageId: asOpaqueId(await stageIdNamed("Aceite")),
      }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);

    await expect(
      pipeline.moveCard(editorCookie, asOpaqueId(lead), {
        expectedLockVersion: 999n,
        toStageId: asOpaqueId(await stageIdNamed("Aceite")),
      }),
    ).rejects.toBeInstanceOf(PipelineStaleError);
    await expect(
      pipeline.moveCard(editorCookie, asOpaqueId(lead), {
        expectedLockVersion: 0n,
        toStageId: asOpaqueId(await stageIdNamed("Aceite")),
      }),
    ).rejects.toBeInstanceOf(InputValidationError);
  });

  it("refuses to archive a stage that an automation or a Lead still uses, and archives an unused one", async () => {
    await expect(
      pipeline.archiveStage(editorCookie, asOpaqueId(await stageIdNamed("Concluída"))),
    ).rejects.toBeInstanceOf(PipelineStageInUseError);

    await pipeline.upsertStage(editorCookie, {
      stageId: asOpaqueId(createUuidV7()),
      expectedLockVersion: null,
      name: "Teste reserva",
      color: "#64748b",
      position: 13,
      type: "EM_TRABALHO",
    });
    const created = await queryAsOwner<{ id: string }>(
      `SELECT id::text AS id FROM sales.pipeline_stage WHERE "agencyId" = ${agency}::uuid AND name = 'Teste reserva'`,
    );
    await pipeline.archiveStage(editorCookie, asOpaqueId(created[0]?.id ?? ""));
    const archived = await queryAsOwner<{ archived: boolean }>(
      `SELECT archived FROM sales.pipeline_stage WHERE "agencyId" = ${agency}::uuid AND name = 'Teste reserva'`,
    );
    expect(archived).toEqual([{ archived: true }]);
  });

  it("moves trip-date cards on the day a trip starts and after it ends, and never reopens a finished card", async () => {
    const lead = await seedLead(await seedCustomer("Viagem Datas"));
    const { token } = await sendQuoteFor(lead, { start: "2029-03-10", end: "2029-03-12" });
    expect(await publicQuotes.acceptPublicQuote(token, "Viagem Datas")).toBe("ACCEPTED");
    await quotes.convertToTrip(editorCookie, (await quoteOfLead(lead)) as OpaqueId);
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");

    await jobs.runTripDates("2029-03-10");
    expect(await stageNameOf(lead)).toBe("Em viagem");

    await jobs.runTripDates("2029-03-13");
    expect(await stageNameOf(lead)).toBe("Concluída");

    await jobs.runTripDates("2029-03-10");
    expect(await stageNameOf(lead)).toBe("Concluída");
  });

  it("tags a Lead waiting on a three-day-old quote once, and only while it waits", async () => {
    const lead = await seedLead(await seedCustomer("Seguimento Due"));
    await sendQuoteFor(lead, { start: "2027-05-01", end: "2027-05-03" });
    expect(await stageNameOf(lead)).toBe("Proposta enviada");

    // A date three days after the send makes the quote due for follow-up.
    await jobs.runFollowUpTags("2030-01-01");
    const [first] = await queryAsOwner<{ tags: string[] }>(
      `SELECT tags FROM sales.lead WHERE id = '${lead}'::uuid`,
    );
    expect(first?.tags).toEqual(["FOLLOW_UP_DUE"]);

    expect(await jobs.runFollowUpTags("2030-01-01")).toBe(0);
  });

  it("lets the worker reach its job functions, but not the sales tables directly", async () => {
    const lead = await seedLead(await seedCustomer("Worker Grant"));
    expect(
      await queryAs<{ stageId: string }>(
        WORKER,
        `SELECT "stageId"::text AS "stageId" FROM job_runtime.read_lead_pipeline(${agency}::uuid, '${lead}'::uuid)`,
      ),
    ).toHaveLength(1);
    expect(await queryErrorCode(() => queryAs(WORKER, `SELECT * FROM sales.lead`))).toBe("42501");
    expect(await queryErrorCode(() => queryAs(WORKER, `UPDATE sales.lead SET tags = '{}'`))).toBe(
      "42501",
    );
  });
});

const quoteOfLead = async (leadId: string): Promise<string | undefined> =>
  (
    await queryAsOwner<{ id: string }>(
      `SELECT id::text AS id FROM sales.quote WHERE "leadId" = '${leadId}'::uuid ORDER BY "createdAt" DESC LIMIT 1`,
    )
  )[0]?.id;

const tripOfQuote = async (quoteId: string): Promise<string | null> =>
  (
    await queryAsOwner<{ tripId: string | null }>(
      `SELECT "convertedTripId"::text AS "tripId" FROM sales.quote WHERE id = '${quoteId}'::uuid`,
    )
  )[0]?.tripId ?? null;

const lockOfStage = async (name: string): Promise<bigint> => {
  const [row] = await queryAsOwner<{ lockVersion: string }>(
    `SELECT "lockVersion"::text AS "lockVersion" FROM sales.pipeline_stage WHERE "agencyId" = ${agency}::uuid AND name = ${sqlLiteral(name)}`,
  );
  return BigInt(row?.lockVersion ?? "0");
};

describe.sequential("pipeline administration and the trip hooks", () => {
  it("accepts a sent quote: the acceptance commits and creates the trip from the quote dates", async () => {
    const lead = await seedLead(await seedCustomer("Com Datas"));
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Porto",
      startDate: "2029-09-01",
      endDate: "2029-09-03",
    });
    const view = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel",
        pvpMinor: 90000n,
        netSupplierMinor: 60000n,
      },
    });
    const sent = await quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
      expectedLockVersion: view.quote.lockVersion,
      expiresAt: null,
    });
    expect(await publicQuotes.acceptPublicQuote(sent.token, "Com Datas")).toBe("ACCEPTED");
    // The dates were required at send, so acceptance has what it needs to create the trip.
    const trip = await tripOfQuote(quote.id);
    expect(trip).not.toBeNull();
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");
  });

  it("applies RESERVATIONS_CONFIRMED only once every reservation of the trip is confirmed", async () => {
    const lead = await seedLead(await seedCustomer("Reservas Confirmadas"));
    const { quoteId, token } = await sendQuoteFor(lead, { start: "2029-06-01", end: "2029-06-03" });
    expect(await publicQuotes.acceptPublicQuote(token, "Reservas Confirmadas")).toBe("ACCEPTED");
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");
    const tripId = await tripOfQuote(quoteId);
    expect(tripId).not.toBeNull();

    // Reservations start PROVISIONAL, so the hook waits.
    expect(
      await hooks.withPipeline(agencyOpaque, (port) =>
        port.onReservationsChanged(asOpaqueId(tripId ?? "")),
      ),
    ).toMatchObject({ moved: false, reason: "PREREQUISITES_PENDING" });
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");

    await queryAsOwner(
      `UPDATE trip_ops.reservation SET state = 'CONFIRMED' WHERE "tripId" = '${tripId}'::uuid`,
    );
    expect(
      await hooks.withPipeline(agencyOpaque, (port) =>
        port.onReservationsChanged(asOpaqueId(tripId ?? "")),
      ),
    ).toMatchObject({ moved: true });
    expect(await stageNameOf(lead)).toBe("Pronto a viajar");
  });

  it("lists, edits and archives lost reasons with a compare-and-swap, and keeps the last stage of each type", async () => {
    const reasons = await pipeline.listLostReasons(editorCookie);
    expect(reasons.map((reason) => reason.label)).toContain("Preço");

    const id = createUuidV7();
    await pipeline.upsertLostReason(editorCookie, {
      reasonId: asOpaqueId(id),
      expectedLockVersion: null,
      label: "Sem interesse",
      position: 6,
    });
    const created = (await pipeline.listLostReasons(editorCookie)).find(
      (reason) => reason.id === id,
    );
    expect(created?.lockVersion).toBe(1n);

    await expect(
      pipeline.upsertLostReason(editorCookie, {
        reasonId: asOpaqueId(id),
        expectedLockVersion: 9n,
        label: "Sem interesse",
        position: 6,
      }),
    ).rejects.toBeInstanceOf(PipelineStaleError);
    await pipeline.upsertLostReason(editorCookie, {
      reasonId: asOpaqueId(id),
      expectedLockVersion: 1n,
      label: "Sem interesse total",
      position: 6,
    });
    await pipeline.archiveLostReason(editorCookie, asOpaqueId(id));
    expect(
      (await pipeline.listLostReasons(editorCookie)).find((reason) => reason.id === id)?.archived,
    ).toBe(true);
    await expect(
      pipeline.archiveLostReason(editorCookie, asOpaqueId(createUuidV7())),
    ).rejects.toBeInstanceOf(PipelineLostReasonNotFoundError);

    // Aceite is the only GANHO stage: it cannot change type.
    await expect(
      pipeline.upsertStage(editorCookie, {
        stageId: asOpaqueId(await stageIdNamed("Aceite")),
        expectedLockVersion: await lockOfStage("Aceite"),
        name: "Aceite",
        color: "#16a34a",
        position: 5,
        type: "EM_TRABALHO",
      }),
    ).rejects.toBeInstanceOf(PipelineLastOfTypeError);
    const [aceite] = await queryAsOwner<{ type: string }>(
      `SELECT type FROM sales.pipeline_stage WHERE "agencyId" = ${agency}::uuid AND name = 'Aceite'`,
    );
    expect(aceite).toEqual({ type: "GANHO" });
  });
});

describe.sequential("re-send, catch-up, exclusions and worker boundaries", () => {
  it("re-sending a quote that was sent back for changes moves the card back to Proposta enviada", async () => {
    const lead = await seedLead(await seedCustomer("Reenvio Round Trip"));
    const { quoteId } = await sendQuoteFor(lead, { start: "2027-05-01", end: "2027-05-03" });
    expect(await stageNameOf(lead)).toBe("Proposta enviada");

    await hooks.withPipeline(agencyOpaque, (port) =>
      port.onCustomerRequestedChanges(asOpaqueId(lead), "Trocar o hotel"),
    );
    expect(await stageNameOf(lead)).toBe("A reformular");

    const quoteLock = async (): Promise<bigint> => {
      const [row] = await queryAsOwner<{ lockVersion: string }>(
        `SELECT "lockVersion"::text AS "lockVersion" FROM sales.quote WHERE id = '${quoteId}'::uuid`,
      );
      return BigInt(row?.lockVersion ?? "0");
    };
    const revised = await quotes.reviseQuote(editorCookie, quoteId, await quoteLock());
    await quotes.sendQuote(editorCookie, quoteId, {
      expectedLockVersion: revised.quote.lockVersion,
      expiresAt: null,
    });
    expect(await stageNameOf(lead)).toBe("Proposta enviada");
  });

  it("catches up a trip whose start day passed while the worker was down", async () => {
    const lead = await seedLead(await seedCustomer("Atraso Sweep"));
    const { token } = await sendQuoteFor(lead, { start: "2029-07-10", end: "2029-07-12" });
    expect(await publicQuotes.acceptPublicQuote(token, "Atraso Sweep")).toBe("ACCEPTED");
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");

    // The worker was down on 10 July; the first sweep that runs is on 11 July.
    await jobs.runTripDates("2029-07-11");
    expect(await stageNameOf(lead)).toBe("Em viagem");
  });

  it("the sweep leaves out cards that are closed or lost", async () => {
    const closed = await seedLead(await seedCustomer("Fechado Sweep"));
    const { token } = await sendQuoteFor(closed, { start: "2029-08-01", end: "2029-08-03" });
    expect(await publicQuotes.acceptPublicQuote(token, "Fechado Sweep")).toBe("ACCEPTED");
    await pipeline.moveCard(editorCookie, asOpaqueId(closed), {
      expectedLockVersion: await lockOfLead(closed),
      toStageId: asOpaqueId(await stageIdNamed("Concluída")),
    });

    const lost = await seedLead(await seedCustomer("Perdido Sweep"));
    const { token: lostToken } = await sendQuoteFor(lost, {
      start: "2029-08-01",
      end: "2029-08-03",
    });
    expect(await publicQuotes.acceptPublicQuote(lostToken, "Perdido Sweep")).toBe("ACCEPTED");
    await pipeline.markLost(editorCookie, asOpaqueId(lost), {
      expectedLockVersion: await lockOfLead(lost),
      lostReasonId: asOpaqueId(await lostReasonIdNamed("Desistiu")),
      note: null,
    });

    const listed = await queryAs<{ leadId: string }>(
      WORKER,
      `SELECT "leadId"::text AS "leadId" FROM job_runtime.list_trip_date_leads('2029-08-02'::date)`,
    );
    const ids = listed.map((row) => row.leadId);
    expect(ids).not.toContain(closed);
    expect(ids).not.toContain(lost);
  });

  it("the worker's stage move refuses a stage that no automation names, and accepts a named one", async () => {
    const lead = await seedLead(await seedCustomer("Worker Stage Guard"));
    const unnamed = createUuidV7();
    await pipeline.upsertStage(editorCookie, {
      stageId: asOpaqueId(unnamed),
      expectedLockVersion: null,
      name: "Sem regra",
      color: "#64748b",
      position: 14,
      type: "EM_TRABALHO",
    });
    const move = (stageId: string) =>
      queryAs<{ result: string }>(
        WORKER,
        `SELECT job_runtime.move_lead_stage_for_job(${agency}::uuid, '${lead}'::uuid, 1, '${stageId}'::uuid, 'teste') AS result`,
      );
    expect((await move(unnamed))[0]?.result).toBe("INVALID_STAGE");
    expect(await stageNameOf(lead)).toBe("Novo pedido");

    expect((await move(await stageIdNamed("Proposta enviada")))[0]?.result).toBe("MOVED");
    expect(await stageNameOf(lead)).toBe("Proposta enviada");
  });

  it("a stale lost-reason command writes nothing: the reason and the stage stay as they were", async () => {
    const lead = await seedLead(await seedCustomer("Perdido Stale"));
    await expect(
      pipeline.markLost(editorCookie, asOpaqueId(lead), {
        expectedLockVersion: 99n,
        lostReasonId: asOpaqueId(await lostReasonIdNamed("Preço")),
        note: null,
      }),
    ).rejects.toBeInstanceOf(PipelineStaleError);
    const [row] = await queryAsOwner<{ reason: string | null }>(
      `SELECT "lostReasonId"::text AS reason FROM sales.lead WHERE id = '${lead}'::uuid`,
    );
    expect(row?.reason).toBeNull();
    expect(await stageNameOf(lead)).toBe("Novo pedido");
  });
});

describe.sequential("pipeline board read model and quote dates", () => {
  const noFilter = { stageId: null, search: null, tag: null } as const;

  /** A Lead with no Customer and no quote: the contact name stands in for the customer. */
  const seedBareLead = async (given: string, family: string): Promise<string> => {
    const id = createUuidV7();
    await queryAsOwner(
      `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                   "state", "lockVersion")
       VALUES ('${id}'::uuid, ${agency}::uuid, 'PHONE', ${sqlLiteral(given)}, ${sqlLiteral(family)}, 'OPEN', 1)`,
    );
    return id;
  };

  it("refuses to send a quote without trip dates, and the card stays where it was", async () => {
    const lead = await seedLead(await seedCustomer("Sem Datas Envio"));
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), { destination: "Faro" });
    const view = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Faro",
        pvpMinor: 90000n,
        netSupplierMinor: 60000n,
      },
    });
    await expect(
      quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
        expectedLockVersion: view.quote.lockVersion,
        expiresAt: null,
      }),
    ).rejects.toMatchObject({ code: "DATES_REQUIRED" });
    expect(await stageNameOf(lead)).toBe("Em orçamentação");
  });

  it("shows each card with its customer, latest quote, value and days in stage", async () => {
    const customer = await seedCustomer("Board Cliente Lda");
    const lead = await seedLead(customer);
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Açores",
      startDate: "2029-09-01",
      endDate: "2029-09-08",
    });
    await quotes.addLine(editorCookie, quote.id as OpaqueId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel",
        pvpMinor: 90000n,
        netSupplierMinor: 60000n,
      },
    });
    // Three Lisbon calendar days in stage: the card has been waiting since then.
    await queryAsOwner(
      `UPDATE sales.lead SET "stageChangedAt" = now() - interval '3 days', "lockVersion" = "lockVersion" + 1 WHERE id = '${lead}'::uuid`,
    );

    const board = await pipeline.listBoard(viewerCookie, noFilter);
    const card = board.leads.find((item) => item.id === lead);
    expect(card).toMatchObject({
      customerName: "Board Cliente Lda",
      destination: "Açores",
      startDate: "2029-09-01",
      endDate: "2029-09-08",
      valueMinor: 90000n,
      valueCurrencyCode: "EUR",
      daysInStage: 3,
      lockVersion: await lockOfLead(lead),
    });
    const column = board.stages.find((stage) => stage.id === card?.stageId);
    expect(column?.name).toBe("Em orçamentação");
  });

  it("never shows negative days in stage when the stage change lies in the future", async () => {
    const lead = await seedBareLead("Ana", "Futuro");
    await queryAsOwner(
      `UPDATE sales.lead SET "stageChangedAt" = now() + interval '5 days', "lockVersion" = "lockVersion" + 1 WHERE id = '${lead}'::uuid`,
    );
    const board = await pipeline.listBoard(viewerCookie, noFilter);
    expect(board.leads.find((item) => item.id === lead)?.daysInStage).toBe(0);
  });

  it("falls back to the contact name and leaves the quote fields empty for a Lead without either", async () => {
    const lead = await seedBareLead("Ana", "Sem Cliente");
    const board = await pipeline.listBoard(viewerCookie, noFilter);
    expect(board.leads.find((item) => item.id === lead)).toMatchObject({
      customerName: "Ana Sem Cliente",
      destination: null,
      startDate: null,
      endDate: null,
      valueMinor: null,
      valueCurrencyCode: null,
      daysInStage: 0,
    });
  });

  it("shows the Lead's own intake destination and dates on the card when it has no quote", async () => {
    const lead = await seedBareLead("Rita", "Intake");
    await queryAsOwner(
      `UPDATE sales.lead SET destination = 'Madeira', "travelStartDate" = '2029-11-01', "travelEndDate" = '2029-11-09',
              "lockVersion" = "lockVersion" + 1 WHERE id = '${lead}'::uuid`,
    );
    const board = await pipeline.listBoard(viewerCookie, noFilter);
    expect(board.leads.find((item) => item.id === lead)).toMatchObject({
      destination: "Madeira",
      startDate: "2029-11-01",
      endDate: "2029-11-09",
    });
    const found = await pipeline.listBoard(viewerCookie, { ...noFilter, search: "madeira" });
    expect(found.leads.map((item) => item.id)).toContain(lead);
  });

  it("reads the Lead page data: stage, deposit, tags, intake fields and readable form answers", async () => {
    const lead = await seedBareLead("Rita", "Pagina");
    await queryAsOwner(
      `UPDATE sales.lead SET destination = 'Açores', "travelStartDate" = '2029-12-01', "travelEndDate" = '2029-12-08',
              "adultCount" = 2, "childCount" = 1, "intakeChannel" = 'WEBSITE', tags = ARRAY['REVIEW'],
              "depositReceivedAt" = '2029-11-20T10:00:00Z',
              "formAnswers" = '{"formTitle":"Pedido","questions":[{"key":"a","label":"Alojamento","type":"text","value":"Hotel"},{"key":"b","label":"Interesses","type":"multi","value":["Praia","Trilhos"]},{"key":"c","label":"Datas","type":"dates","value":{"start":"2029-12-01","end":"2029-12-08"}},{"key":"d","label":"Vazio","type":"text","value":""}]}'::jsonb,
              "lockVersion" = "lockVersion" + 1
        WHERE id = '${lead}'::uuid`,
    );
    const info = await pipeline.getLeadInfo(viewerCookie, asOpaqueId(lead));
    expect(info).toMatchObject({
      stageName: "Novo pedido",
      stageType: "NOVO",
      depositReceivedAt: "2029-11-20T10:00:00.000Z",
      tags: ["REVIEW"],
      intakeChannel: "WEBSITE",
      destination: "Açores",
      travelStartDate: "2029-12-01",
      travelEndDate: "2029-12-08",
      adultCount: 2,
      childCount: 1,
    });
    expect(info.stageColor).toMatch(/^#[0-9a-fA-F]{6}$/u);
    expect(info.formAnswers).toEqual({
      formTitle: "Pedido",
      questions: [
        { label: "Alojamento", value: "Hotel" },
        { label: "Interesses", value: "Praia, Trilhos" },
        { label: "Datas", value: "2029-12-01 – 2029-12-08" },
      ],
    });
    // Later board tests filter by the REVIEW tag: leave no trace.
    await queryAsOwner(
      `UPDATE sales.lead SET tags = '{}', "lockVersion" = "lockVersion" + 1 WHERE id = '${lead}'::uuid`,
    );
  });

  it("refuses the Lead page data for an unknown Lead", async () => {
    await expect(pipeline.getLeadInfo(viewerCookie, asOpaqueId(createUuidV7()))).rejects.toThrow();
  });

  it("filters the board by customer or destination without regard to case, and by tag", async () => {
    const lead = await seedLead(await seedCustomer("Filtro Porto Viagens"));
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Porto",
      startDate: "2029-10-01",
      endDate: "2029-10-03",
    });
    expect(quote.id).toBeTruthy();
    await queryAsOwner(
      `UPDATE sales.lead SET tags = ARRAY['REVIEW'], "lockVersion" = "lockVersion" + 1 WHERE id = '${lead}'::uuid`,
    );

    const byName = await pipeline.listBoard(viewerCookie, { ...noFilter, search: "filtro porto" });
    expect(byName.leads.map((item) => item.id)).toEqual([lead]);
    const byDestination = await pipeline.listBoard(viewerCookie, { ...noFilter, search: "PORTO" });
    expect(byDestination.leads.map((item) => item.id)).toContain(lead);
    const none = await pipeline.listBoard(viewerCookie, {
      ...noFilter,
      search: "zzz-sem-resultados",
    });
    expect(none.leads).toEqual([]);
    const tagged = await pipeline.listBoard(viewerCookie, { ...noFilter, tag: "REVIEW" });
    expect(tagged.leads.map((item) => item.id)).toEqual([lead]);
  });

  it("lists archived stages only when asked, hides an archived empty column, and lists every automation", async () => {
    const before = await pipeline.listStages(viewerCookie);
    const created = await pipeline.upsertStage(editorCookie, {
      stageId: createUuidV7() as OpaqueId,
      expectedLockVersion: null,
      name: "Arquivo de teste",
      color: "#64748b",
      position: Math.max(...before.map((stage) => stage.position)) + 1,
      type: "CONCLUIDO",
    });
    expect(created).toBeUndefined();
    const stages = await pipeline.listStages(viewerCookie);
    const archivable = stages.find((stage) => stage.name === "Arquivo de teste");
    expect(archivable).toBeDefined();
    await pipeline.archiveStage(editorCookie, archivable!.id);

    const after = await pipeline.listStages(viewerCookie);
    expect(after.find((stage) => stage.id === archivable!.id)).toMatchObject({ archived: true });
    const board = await pipeline.listBoard(viewerCookie, noFilter);
    expect(board.stages.some((stage) => stage.id === archivable!.id)).toBe(false);

    const automations = await pipeline.listAutomations(viewerCookie);
    expect(automations).toHaveLength(12);
    const sent = automations.find((item) => item.event === "QUOTE_SENT");
    expect(sent?.stageId).toBe(await stageIdNamed("Proposta enviada"));
    expect(automations.find((item) => item.event === "TRIP_DOCS_PUBLISHED")?.stageId).toBeNull();
  });
});

describe.sequential("post-acceptance: reservations, deposit and ready messages", () => {
  it("confirms every reservation with its supplier reference, moves the Lead to Pronto a viajar, and never moves it back", async () => {
    const lead = await seedLead(await seedCustomer("Confirma Reservas"));
    const { quoteId, token } = await sendQuoteFor(lead, { start: "2029-07-01", end: "2029-07-03" });
    expect(await publicQuotes.acceptPublicQuote(token, "Confirma Reservas")).toBe("ACCEPTED");
    const tripId = (await tripOfQuote(quoteId)) ?? "";
    expect(await stageNameOf(lead)).toBe("Aguarda pagamento e documentos");

    const reservations = await queryAsOwner<{ id: string; lockVersion: string }>(
      `SELECT id::text AS id, "lockVersion"::text AS "lockVersion"
         FROM trip_ops.reservation WHERE "tripId" = '${tripId}'::uuid ORDER BY id`,
    );
    expect(reservations.length).toBeGreaterThan(0);

    // A reservation still pending keeps the Lead where it is, so the rule waits for the last one.
    await expect(
      tripOps.confirmReservation(operatorCookie, {
        tripId: asOpaqueId(tripId),
        reservationId: asOpaqueId(reservations[0]?.id ?? ""),
        expectedLockVersion: 99n,
        supplierReference: "LOC-STALE",
      }),
    ).rejects.toBeInstanceOf(OptimisticConflictError);
    await expect(
      tripOps.confirmReservation(operatorCookie, {
        tripId: asOpaqueId(tripId),
        reservationId: asOpaqueId(reservations[0]?.id ?? ""),
        expectedLockVersion: BigInt(reservations[0]?.lockVersion ?? "0"),
        supplierReference: "x".repeat(61),
      }),
    ).rejects.toBeInstanceOf(InputValidationError);

    for (const [index, reservation] of reservations.entries()) {
      await tripOps.confirmReservation(operatorCookie, {
        tripId: asOpaqueId(tripId),
        reservationId: asOpaqueId(reservation.id),
        expectedLockVersion: BigInt(reservation.lockVersion),
        supplierReference: `LOC-${index + 1}`,
      });
    }
    expect(await stageNameOf(lead)).toBe("Pronto a viajar");

    // Unconfirming one reservation returns it to pending and leaves the Lead where it is.
    const [first] = reservations;
    if (first === undefined) throw new Error("No reservation of the trip");
    const confirmed = BigInt(first.lockVersion) + 1n;
    await expect(
      tripOps.confirmReservation(operatorCookie, {
        tripId: asOpaqueId(tripId),
        reservationId: asOpaqueId(first.id),
        expectedLockVersion: confirmed,
        supplierReference: "LOC-AGAIN",
      }),
    ).rejects.toBeInstanceOf(ReservationStateError);
    await tripOps.unconfirmReservation(operatorCookie, {
      tripId: asOpaqueId(tripId),
      reservationId: asOpaqueId(first.id),
      expectedLockVersion: confirmed,
    });
    const [state] = await queryAsOwner<{ state: string; supplierReference: string }>(
      `SELECT state, "supplierReference" FROM trip_ops.reservation WHERE id = '${first.id}'::uuid`,
    );
    expect(state).toEqual({ state: "PROVISIONAL", supplierReference: "LOC-1" });
    expect(await stageNameOf(lead)).toBe("Pronto a viajar");

    // A viewer without trip editing cannot confirm.
    await expect(
      tripOps.unconfirmReservation(viewerCookie, {
        tripId: asOpaqueId(tripId),
        reservationId: asOpaqueId(first.id),
        expectedLockVersion: confirmed + 1n,
      }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
  });

  it("clears the deposit mark without moving the card back", async () => {
    const lead = await seedLead(await seedCustomer("Sinal Desfeito"));
    await pipeline.moveCard(editorCookie, asOpaqueId(lead), {
      expectedLockVersion: await lockOfLead(lead),
      toStageId: asOpaqueId(await stageIdNamed("Aceite")),
    });
    await pipeline.markDepositReceived(editorCookie, asOpaqueId(lead));
    await pipeline.markDepositNotReceived(editorCookie, asOpaqueId(lead));

    const [row] = await queryAsOwner<{ deposit: boolean }>(
      `SELECT "depositReceivedAt" IS NOT NULL AS deposit FROM sales.lead WHERE id = '${lead}'::uuid`,
    );
    expect(row?.deposit).toBe(false);
    expect(await stageNameOf(lead)).toBe("Aceite");
    // Undoing twice is harmless.
    await pipeline.markDepositNotReceived(editorCookie, asOpaqueId(lead));
  });

  it("prepares the acceptance message once the quote is accepted, and the trip documents message only after publication", async () => {
    const lead = await seedLead(await seedCustomer("Mensagens Pronto"));
    await expect(
      messages.acceptanceMessage(operatorCookie, asOpaqueId(lead)),
    ).rejects.toBeInstanceOf(ReadyMessageConflictError);

    const { token } = await sendQuoteFor(lead, { start: "2029-08-01", end: "2029-08-03" });
    expect(await publicQuotes.acceptPublicQuote(token, "Mensagens Pronto")).toBe("ACCEPTED");

    await queryAsOwner(
      `UPDATE organization.agency SET iban = 'PT50000201231234567890154',
              "paymentInstructions" = 'Indicar o nome do titular na transferência.'
        WHERE id = ${agency}::uuid`,
    );
    const message = await messages.acceptanceMessage(operatorCookie, asOpaqueId(lead));
    expect(message.text).toContain("Olá Mensagens,");
    expect(message.text).toContain("IBAN: PT50 0002 0123 1234 5678 9015 4");
    expect(message.text).toContain("Indicar o nome do titular na transferência.");
    expect(message.text).toMatch(/sinal de \d[\d\u00a0]*,\d{2}\u00a0€/u);
    expect(message.whatsappUrl.startsWith("https://wa.me/?text=")).toBe(true);

    // The link in the text is a fresh one: its hash is stored for the accepted quote, next to the sent link.
    const minted = /https:\/\/propostas\.test\/v\/([A-Za-z0-9_-]{43})/u.exec(message.text)?.[1];
    expect(minted).toBeDefined();
    expect(minted).not.toBe(token);
    const mintedHash = Buffer.from(
      hashPresentedShareToken(createShareTokenCrypto(), minted) as Uint8Array,
    ).toString("hex");
    const [links] = await queryAsOwner<{ total: string; mintedLinks: string }>(
      `SELECT count(*)::text AS total,
              (count(*) FILTER (WHERE encode(link."tokenHash", 'hex') = '${mintedHash}'))::text AS "mintedLinks"
         FROM sales.quote_share_link AS link
         JOIN sales.quote AS quote ON quote.id = link."quoteId"
        WHERE quote."leadId" = '${lead}'::uuid AND link."revokedAt" IS NULL`,
    );
    expect(links).toEqual({ total: "2", mintedLinks: "1" });
    const again = await messages.acceptanceMessage(operatorCookie, asOpaqueId(lead));
    expect(again.text).not.toContain(minted);

    // A viewer who may read but not send cannot mint a link.
    await expect(messages.acceptanceMessage(viewerCookie, asOpaqueId(lead))).rejects.toBeInstanceOf(
      StaffAuthorizationError,
    );

    await expect(messages.tripDocsMessage(operatorCookie, asOpaqueId(lead))).rejects.toMatchObject({
      code: "TRIP_DOCS_NOT_PUBLISHED",
    });
  });
});
