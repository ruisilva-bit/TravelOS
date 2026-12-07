import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  asOpaqueId,
  createStaffRequestFormOperations,
  GatewayRemoteRejectedError,
  hashPresentedShareToken,
  runGatewaySync,
  type GatewayRemotePort,
  type OpaqueId,
  type StaffRequestFormOperations,
} from "../../packages/backend-core/src/index.js";
import {
  createEncryptedFileStore,
  createGatewayConversionSweep,
  createPostgresGatewayLocal,
  createPostgresStaffQuoteImageOperations,
  createPostgresPersistence,
  createPostgresRequestFormRepository,
  createPostgresStaffQuoteOperations,
  createShareTokenCrypto,
  createStaffAccessRepository,
  createSupabaseSyncRepository,
  createUuidV7,
  readGatewayStateRow,
  retryGatewayDeadLetters,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import {
  defaultRequestFormDraft,
  FormDraftV1Schema,
} from "../../packages/contracts/src/forms/form-definition-v1.js";
import {
  createOwnerClient,
  host,
  port,
  registrySessionResolver,
  repositoryRoot,
  createStaff,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence as adminFixturePersistence,
  queryAsOwner,
  setupTripFixtures,
  sqlLiteral,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

// Two disposable databases: the local TravelOS database (migrated to head through the real chain) and an
// emulated Supabase database built from the real exchange SQL, with the emulated Supabase roles. The CT200
// side connects to the emulated Supabase as travelos_sync over TCP, as it does in production.

const SUPABASE_DATABASE = "travelos_gateway_supabase";
const FORM_SLUG = "pedido-viagem";
const SUBMITTED_AT = "2026-11-30T09:00:00.000Z";
const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
/** Commons is never reached from these tests (no network): the import source refuses every title. */
const noCommons = {
  resolve: async () => null,
  download: async () => new Uint8Array(),
};

let owner: Client;
let supabase: Client;
let localPersistence: PostgresPersistence<Record<string, never>>;
let adminPersistence: PostgresPersistence<Record<string, never>>;
let remote: ReturnType<typeof createSupabaseSyncRepository>;
let formId: string;
let editorCookie = "";
let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
const shareTokens = createShareTokenCrypto();

const answers = {
  name: "Ana Silva",
  email: "ana.silva@synthetic.test",
  consent: true,
  destino: "Açores",
  datas: { start: "2027-05-01", end: "2027-05-10" },
  adultos: 2,
  criancas: 1,
  orcamento: 2500,
  origem: "Lisboa",
};

/** A website submission as the Edge Function stores it: written as the superuser, as the website would. */
const insertRemoteSubmission = async (id: string, slug: string, version = 1) => {
  await supabase.query(
    `INSERT INTO form_submissions (id, slug, version, answers, ip_hash, created_at)
     VALUES ($1::uuid, $2, $3, $4::jsonb, $5, $6::timestamptz)`,
    [id, slug, version, JSON.stringify(answers), "a".repeat(64), SUBMITTED_AT],
  );
};

const remoteRowCount = async (id: string): Promise<number> =>
  Number(
    (
      await supabase.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM form_submissions WHERE id = $1::uuid`,
        [id],
      )
    ).rows[0]?.count ?? 0,
  );

const leadCount = async (remoteId: string): Promise<number> =>
  Number(
    (
      await owner.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM sales.lead WHERE "remoteSubmissionId" = $1`,
        [remoteId],
      )
    ).rows[0]?.count ?? 0,
  );

const createEmulatedSupabase = async (): Promise<void> => {
  const bootstrap = new Client({ host, port, user: "postgres", database: "postgres" });
  await bootstrap.connect();
  await bootstrap.query(`DROP DATABASE IF EXISTS ${SUPABASE_DATABASE}`);
  await bootstrap.query(`CREATE DATABASE ${SUPABASE_DATABASE}`);
  await bootstrap.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'travelos_sync') THEN CREATE ROLE travelos_sync NOLOGIN; END IF;
    END $$;
  `);
  await bootstrap.end();

  supabase = new Client({ host, port, user: "postgres", database: SUPABASE_DATABASE });
  await supabase.connect();
  await supabase.query(`GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role`);
  await supabase.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role`,
  );
  await supabase.query(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role`,
  );
  await supabase.query(
    await readFile(path.join(repositoryRoot, "supabase/migrations/0001_exchange.sql"), "utf8"),
  );
  // The CT200 login is set by the owner in production (supabase/README.md step 3); the test sets a
  // passwordless login so the sync can connect over the loopback address.
  await supabase.query(`ALTER ROLE travelos_sync LOGIN`);
};

const syncUrl = (): string =>
  `postgres://travelos_sync@localhost:${port}/${SUPABASE_DATABASE}?host=${encodeURIComponent(host)}`;

beforeAll(async () => {
  await setupTripFixtures("travelos_gateway_local");
  owner = await createOwnerClient(databaseName);
  const managerCookie = (
    await createStaff(owner, sessions, "gateway-manager", ["agency.manage_settings"], {
      agencyId: agencyId as string,
    })
  ).cookie;
  adminPersistence = adminFixturePersistence as PostgresPersistence<Record<string, never>>;
  const operations: StaffRequestFormOperations = createStaffRequestFormOperations({
    repository: createPostgresRequestFormRepository(adminPersistence),
    authorizationRepository: createStaffAccessRepository(adminPersistence),
    sessionResolver,
    isPublishableDraft: (draft) => FormDraftV1Schema.safeParse(draft).success,
  });
  editorCookie = (
    await createStaff(
      owner,
      sessions,
      "gateway-editor",
      [
        "quote.view",
        "quote.edit",
        "quote.send",
        "customer.view",
        "trip.edit",
        "sales.view",
        "sales.edit",
      ],
      { agencyId: agencyId as string, recentMfa: true },
    )
  ).cookie;
  quotes = createPostgresStaffQuoteOperations(adminPersistence, {
    sessionResolver,
    shareTokens,
    publicBaseUrl: "https://propostas.test",
  });
  formId = createUuidV7();
  await operations.createForm(managerCookie, {
    formId: asOpaqueId(formId),
    slug: FORM_SLUG,
    draft: defaultRequestFormDraft("Pedido de viagem"),
  });
  const detail = await operations.getForm(managerCookie, asOpaqueId(formId));
  await operations.publish(managerCookie, asOpaqueId(formId), {
    expectedLockVersion: detail.lockVersion,
  });

  localPersistence = createPostgresPersistence({
    host,
    port,
    database: databaseName,
    user: "travelos_worker",
    tls: { mode: "DISABLED_LOOPBACK_ONLY" },
    applicationName: "gateway-sync-test",
    maxConnections: 3,
  });
  await createEmulatedSupabase();
  remote = createSupabaseSyncRepository(syncUrl());
});

afterAll(async () => {
  await remote?.close();
  await localPersistence?.destroy();
  await supabase?.end();
  await owner?.end();
  await teardownTripFixtures();
});

describe.sequential("gateway sync against the emulated Supabase (0011)", () => {
  it("imports a collected submission locally, then deletes the remote row, and records the run", async () => {
    const remoteId = createUuidV7();
    await insertRemoteSubmission(remoteId, FORM_SLUG);
    const local = createPostgresGatewayLocal(localPersistence);

    const result = await runGatewaySync({ remote, local }, Date.parse("2026-11-30T10:00:00.000Z"));
    expect(result).toMatchObject({ pulledSubmissions: 1, errors: 0, deadLetters: 0 });
    expect(await leadCount(remoteId)).toBe(1);
    expect(await remoteRowCount(remoteId)).toBe(0);

    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.lastSuccessAt?.toISOString()).toBe("2026-11-30T10:00:00.000Z");
    expect(state?.lastErrorKind).toBeNull();
  });

  it("keeps a sanitized error class of an unreachable website, and clears it on the next good run", async () => {
    const local = createPostgresGatewayLocal(localPersistence);
    // Nothing listens on port 1: the driver reports ECONNREFUSED, which becomes HOST_UNREACHABLE.
    const unreachable = createSupabaseSyncRepository(
      `postgres://travelos_sync@127.0.0.1:1/${SUPABASE_DATABASE}`,
    );
    try {
      const failed = await runGatewaySync(
        { remote: unreachable, local },
        Date.parse("2026-11-30T10:10:00.000Z"),
      );
      expect(failed.errors).toBe(1);
    } finally {
      await unreachable.close();
    }
    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.lastErrorKind).toBe("REMOTE_UNAVAILABLE");
    expect(state?.lastErrorDetail).toBe("HOST_UNREACHABLE");

    await runGatewaySync({ remote, local }, Date.parse("2026-11-30T10:11:00.000Z"));
    const cleared = await readGatewayStateRow(adminPersistence);
    expect(cleared?.lastErrorKind).toBeNull();
    expect(cleared?.lastErrorDetail).toBeNull();
  });

  it("reimport is idempotent across a crash between the local commit and the remote delete", async () => {
    const remoteId = createUuidV7();
    await insertRemoteSubmission(remoteId, FORM_SLUG);
    const local = createPostgresGatewayLocal(localPersistence);
    let failNextDelete = true;
    const flakyRemote: GatewayRemotePort = {
      ...remote,
      listSubmissions: (limit, skip) => remote.listSubmissions(limit, skip),
      deleteSubmission: async (id) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error("simulated crash after commit");
        }
        await remote.deleteSubmission(id);
      },
    };

    const first = await runGatewaySync(
      { remote: flakyRemote, local },
      Date.parse("2026-11-30T10:01:00.000Z"),
    );
    expect(first).toMatchObject({ errors: 1 });
    expect(await leadCount(remoteId)).toBe(1);
    expect(await remoteRowCount(remoteId)).toBe(1);

    const second = await runGatewaySync(
      { remote: flakyRemote, local },
      Date.parse("2026-11-30T10:02:00.000Z"),
    );
    expect(second).toMatchObject({ pulledSubmissions: 1, errors: 0 });
    expect(await leadCount(remoteId)).toBe(1);
    expect(await remoteRowCount(remoteId)).toBe(0);
  });

  it("keeps a submission for an unknown form as a dead letter and never deletes it", async () => {
    const remoteId = createUuidV7();
    await insertRemoteSubmission(remoteId, "formulario-inexistente");
    const local = createPostgresGatewayLocal(localPersistence);

    const result = await runGatewaySync({ remote, local }, Date.parse("2026-11-30T10:03:00.000Z"));
    expect(result).toMatchObject({ deadLetters: 1, errors: 0 });
    expect(await leadCount(remoteId)).toBe(0);
    expect(await remoteRowCount(remoteId)).toBe(1);

    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.deadLetterCount).toBe(1);

    // A second run neither counts it again nor lets it block the batch.
    const again = await runGatewaySync({ remote, local }, Date.parse("2026-11-30T10:04:00.000Z"));
    expect(again).toMatchObject({ deadLetters: 0, errors: 0 });
    expect(await remoteRowCount(remoteId)).toBe(1);
  });
});

// ---------------------------------------------------------------------------------------------------
// Events, push queue, status
// ---------------------------------------------------------------------------------------------------

const seedLead = async (displayName: string): Promise<string> => {
  const customerId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
     VALUES ('${customerId}'::uuid, ${sqlLiteral(agencyId as string)}::uuid, ${sqlLiteral(displayName)})`,
  );
  const personId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."person" ("id", "agencyId", "givenName", "familyName", "email")
     VALUES ('${personId}'::uuid, ${sqlLiteral(agencyId as string)}::uuid, 'Ana', 'Gateway', 'gateway@example.test')`,
  );
  await queryAsOwner(
    `INSERT INTO "crm"."customer_person" ("agencyId", "customerId", "personId", "role", "isPrimary")
     VALUES (${sqlLiteral(agencyId as string)}::uuid, '${customerId}'::uuid, '${personId}'::uuid, 'PRIMARY_CONTACT', true)`,
  );
  const leadId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                 "state", "lockVersion", "customerId")
     VALUES ('${leadId}'::uuid, ${sqlLiteral(agencyId as string)}::uuid, 'WEBSITE', 'Ana', 'Gateway', 'OPEN', 1, '${customerId}'::uuid)`,
  );
  return leadId;
};

const POISON = {
  supplier: "FornecedorSecretoZX81",
  lineNote: "NotaDeLinhaSecretaQW42",
  quoteNote: "NotaInternaDoOrcamentoJK07",
  net: "6123457",
};

/** Creates a quote with poisoned internal fields and sends it. */
const sendPoisonedQuote = async (leadId: string, expiresAt: string | null = null) => {
  const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
    destination: "Porto",
    startDate: "2027-05-01",
    endDate: "2027-05-03",
  });
  const withLine = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
    section: "BASE",
    line: {
      category: "ACCOMMODATION",
      service: "Hotel Porto",
      supplier: POISON.supplier,
      internalNote: POISON.lineNote,
      pvpMinor: 90000n,
      netSupplierMinor: BigInt(POISON.net),
    },
  });
  const withNote = await quotes.updateQuote(editorCookie, quote.id as OpaqueId, {
    expectedLockVersion: withLine.quote.lockVersion,
    patch: {
      title: withLine.quote.title,
      destination: withLine.quote.destination,
      startDate: withLine.quote.startDate,
      endDate: withLine.quote.endDate,
      adults: withLine.quote.adults,
      children: withLine.quote.children,
      validUntil: withLine.quote.validUntil,
      pvpOverrideMinor: null,
      targetMarginBp: withLine.quote.targetMarginBp,
      agencyNetShareBp: withLine.quote.agencyNetShareBp,
      depositBp: withLine.quote.depositBp,
      balanceDueDays: withLine.quote.balanceDueDays,
      heroImageUrl: null,
      intro: null,
      internalNotes: POISON.quoteNote,
      excludedItems: [],
    },
  });
  const sent = await quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
    expectedLockVersion: withNote.quote.lockVersion,
    expiresAt,
  });
  return { quoteId: quote.id as string, token: sent.token };
};

const hashHex = (token: string): string => {
  const hash = hashPresentedShareToken(shareTokens, token);
  if (hash === null) throw new Error("bad token");
  return Buffer.from(hash).toString("hex");
};

const insertEvent = async (
  token: string,
  kind: string,
  payload: unknown,
  clickedAt: string,
): Promise<string> => {
  const id = createUuidV7();
  await supabase.query(
    `INSERT INTO public_events (id, token_hash, kind, payload, clicked_at)
     VALUES ($1::uuid, decode($2, 'hex'), $3, $4::jsonb, $5::timestamptz)`,
    [id, hashHex(token), kind, JSON.stringify(payload), clickedAt],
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

const quoteState = async (quoteId: string) =>
  (
    await queryAsOwner<{ state: string; acceptedAt: Date | null; actor: string | null }>(
      `SELECT quote.state, acceptance."acceptedAt",
              (SELECT event.actor FROM sales.lead_stage_event AS event
                WHERE event."leadId" = quote."leadId" ORDER BY event.at DESC LIMIT 1) AS actor
         FROM sales.quote AS quote
         LEFT JOIN sales.quote_acceptance AS acceptance ON acceptance."agencyId" = quote."agencyId"
          AND acceptance."versionId" IN (SELECT id FROM sales.quote_version WHERE "quoteId" = quote.id)
        WHERE quote.id = '${quoteId}'::uuid`,
    )
  )[0];

const remoteDocumentCount = async (token: string): Promise<number> =>
  Number(
    (
      await supabase.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM public_documents WHERE token_hash = decode($1, 'hex')`,
        [hashHex(token)],
      )
    ).rows[0]?.count ?? 0,
  );

let tick = Date.now();
const nextNow = (): number => {
  tick += 61_000;
  return tick;
};

describe.sequential("gateway events, push queue and status (0011)", () => {
  it("accept uses click time: a click before validUntil, imported after it, is ACCEPTED", async () => {
    const leadId = await seedLead("Cliente Clique");
    const { quoteId, token } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    // The quote's validity ended yesterday. The click was the day before it ended, with the website clock.
    const clickedAt = new Date(Date.now() - 36 * 3_600_000).toISOString();
    const dayOfClick = clickedAt.slice(0, 10);
    await queryAsOwner(
      `UPDATE sales.quote SET "validUntil" = '${dayOfClick}'::date WHERE id = '${quoteId}'::uuid`,
    );
    const eventId = await insertEvent(token, "ACCEPT", {}, clickedAt);

    // Flaky delete: the local commit happens, the remote delete fails once.
    let failNextDelete = true;
    const flaky: GatewayRemotePort = {
      ...remote,
      deleteEvent: async (id) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error("simulated crash after commit");
        }
        await remote.deleteEvent(id);
      },
    };
    const first = await runGatewaySync({ remote: flaky, local }, nextNow());
    expect(first.errors).toBe(1);
    const accepted = await quoteState(quoteId);
    expect(accepted?.state).toBe("ACCEPTED");
    expect(accepted?.acceptedAt?.toISOString()).toBe(clickedAt);
    expect(accepted?.actor).toBe("CUSTOMER_LINK");
    expect(await stageNameOf(leadId)).toBe("Aceite");

    // Handled again after the crash: nothing is applied twice and the remote event goes.
    const second = await runGatewaySync({ remote: flaky, local }, nextNow());
    expect(second).toMatchObject({ pulledEvents: 1, errors: 0 });
    const acceptances = await queryAsOwner<{ n: string }>(
      `SELECT count(*)::text AS n FROM sales.quote_acceptance acc JOIN sales.quote_version v ON v.id = acc."versionId"
        WHERE v."quoteId" = '${quoteId}'::uuid`,
    );
    expect(acceptances[0]?.n).toBe("1");
    expect(
      (await supabase.query(`SELECT 1 FROM public_events WHERE id = $1::uuid`, [eventId])).rowCount,
    ).toBe(0);
  });

  it("a link that expired between the click and the import is still extended, and its page is pushed again", async () => {
    const leadId = await seedLead("Cliente Expirou");
    const sent = await sendPoisonedQuote(leadId, new Date(Date.now() + 2_000).toISOString());
    const quote = { id: sent.quoteId };
    const local = createPostgresGatewayLocal(localPersistence);
    const clickedAt = new Date(Date.now() - 1_000).toISOString();
    await insertEvent(sent.token, "ACCEPT", {}, clickedAt);
    await queryAsOwner(`SELECT pg_sleep(2.5)`);

    const result = await runGatewaySync({ remote, local }, nextNow());
    expect(result).toMatchObject({ pulledEvents: 1, errors: 0 });
    expect((await quoteState(quote.id))?.state).toBe("ACCEPTED");
    const [link] = await queryAsOwner<{ extended: boolean }>(
      `SELECT "expiresAt" > now() + interval '80 days' AS extended
         FROM sales.quote_share_link WHERE "quoteId" = '${quote.id}'::uuid`,
    );
    expect(link?.extended).toBe(true);

    await runGatewaySync({ remote, local }, nextNow());
    const expiry = await supabase.query<{ live: boolean }>(
      `SELECT expires_at > now() + interval '80 days' AS live
         FROM public_documents WHERE token_hash = decode($1, 'hex')`,
      [hashHex(sent.token)],
    );
    expect(expiry.rows[0]?.live).toBe(true);
  });

  it("records a local refusal without failing and still deletes the remote event", async () => {
    const leadId = await seedLead("Cliente Duplo");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    const now = new Date().toISOString();
    await insertEvent(token, "ACCEPT", {}, now);
    await insertEvent(token, "ACCEPT", {}, now);

    const result = await runGatewaySync({ remote, local }, nextNow());
    expect(result).toMatchObject({ pulledEvents: 2, refusedEvents: 1, errors: 0 });
    expect((await quoteState(quoteId))?.state).toBe("ACCEPTED");
    const remaining = await supabase.query(
      `SELECT 1 FROM public_events WHERE token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    expect(remaining.rowCount).toBe(0);
  });

  it("REQUEST_CHANGES moves the card to A reformular and stores the comment, once", async () => {
    const leadId = await seedLead("Cliente Alteracoes");
    const { token } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await insertEvent(
      token,
      "REQUEST_CHANGES",
      { text: "Gostaria de um hotel mais perto do centro" },
      new Date().toISOString(),
    );
    let failNextDelete = true;
    const flaky: GatewayRemotePort = {
      ...remote,
      deleteEvent: async (id) => {
        if (failNextDelete) {
          failNextDelete = false;
          throw new Error("simulated crash");
        }
        await remote.deleteEvent(id);
      },
    };
    await runGatewaySync({ remote: flaky, local }, nextNow());
    await runGatewaySync({ remote: flaky, local }, nextNow());

    expect(await stageNameOf(leadId)).toBe("A reformular");
    const comments = await queryAsOwner<{ body: string }>(
      `SELECT body FROM sales.lead_customer_comment WHERE "leadId" = '${leadId}'::uuid`,
    );
    expect(comments).toEqual([{ body: "Gostaria de um hotel mais perto do centro" }]);
  });

  it("handles a TRAVELLER_DATA event for a proposal that was not accepted as a refusal and removes it", async () => {
    const leadId = await seedLead("Cliente Viajantes");
    const { token } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await insertEvent(token, "TRAVELLER_DATA", { travellers: [] }, new Date().toISOString());
    const result = await runGatewaySync({ remote, local }, nextNow());
    expect(result).toMatchObject({ refusedEvents: 1, errors: 0 });
    const rows = await supabase.query(
      `SELECT 1 FROM public_events WHERE kind = 'TRAVELLER_DATA' AND token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    expect(rows.rowCount).toBe(0);
  });

  it("remote never receives INTERNAL_ONLY fields, and a revoked link is removed", async () => {
    const leadId = await seedLead("Cliente Veneno");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    expect((await readGatewayStateRow(adminPersistence))?.pendingPush).toBeGreaterThan(0);

    const result = await runGatewaySync({ remote, local }, nextNow());
    expect(result.errors).toBe(0);
    expect(await remoteDocumentCount(token)).toBe(1);
    expect((await readGatewayStateRow(adminPersistence))?.pendingPush).toBe(0);

    // Every remote row, as text, searched for each poisoned value.
    const dump: string[] = [];
    for (const table of [
      "form_definitions",
      "form_submissions",
      "public_documents",
      "public_events",
      "published_files",
    ]) {
      const rows = await supabase.query(`SELECT t::text AS row FROM ${table} AS t`);
      dump.push(...rows.rows.map((row: { row: string }) => row.row));
    }
    const everything = dump.join("\n");
    expect(everything).toContain("Hotel Porto");
    for (const secret of [POISON.supplier, POISON.lineNote, POISON.quoteNote, POISON.net]) {
      expect(everything).not.toContain(secret);
    }
    // The published form definition is on the website and has no form id.
    const form = await supabase.query<{ definition: Record<string, unknown> }>(
      `SELECT definition FROM form_definitions WHERE slug = $1`,
      [FORM_SLUG],
    );
    expect(form.rows[0]?.definition["formId"]).toBeUndefined();
    expect(form.rows[0]?.definition["fields"]).toBeDefined();

    const [link] = await queryAsOwner<{ id: string }>(
      `SELECT "shareLinkId"::text AS id FROM sales.quote_share_link WHERE "quoteId" = '${quoteId}'::uuid`,
    );
    await quotes.revokeShareLink(editorCookie, asOpaqueId(link?.id ?? ""));
    await runGatewaySync({ remote, local }, nextNow());
    expect(await remoteDocumentCount(token)).toBe(0);
  });

  it("an unpublished form is removed from the website", async () => {
    const local = createPostgresGatewayLocal(localPersistence);
    await runGatewaySync({ remote, local }, nextNow());
    const present = await supabase.query(`SELECT 1 FROM form_definitions WHERE slug = $1`, [
      FORM_SLUG,
    ]);
    expect(present.rowCount).toBe(1);

    await queryAsOwner(
      `SELECT sales.unpublish_request_form(${sqlLiteral(agencyId as string)}::uuid, '${formId}'::uuid,
                (SELECT "lockVersion" FROM sales.request_form WHERE id = '${formId}'::uuid))`,
    );
    await runGatewaySync({ remote, local }, nextNow());
    const gone = await supabase.query(`SELECT 1 FROM form_definitions WHERE slug = $1`, [
      FORM_SLUG,
    ]);
    expect(gone.rowCount).toBe(0);
  });

  it("retries a failing push with backoff, dead-letters it after 48 attempts, and re-queues it once the website is back", async () => {
    const leadId = await seedLead("Cliente Falha");
    const { token } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    const before = (await readGatewayStateRow(adminPersistence))?.deadLetterCount ?? 0;
    const broken: GatewayRemotePort = {
      ...remote,
      putDocument: async () => {
        throw new Error("simulated outage");
      },
    };
    let now = nextNow();
    const first = await runGatewaySync({ remote: broken, local }, now);
    expect(first.errors).toBeGreaterThan(0);
    // Backoff: an immediate second run does not retry the same job.
    const immediate = await runGatewaySync({ remote: broken, local }, now + 1_000);
    expect(immediate.errors).toBe(0);
    expect((await readGatewayStateRow(adminPersistence))?.pendingPush).toBeGreaterThan(0);

    // The first run was attempt 1; 47 more make 48 (a run after that would count as a success and re-queue).
    for (let attempt = 0; attempt < 47; attempt += 1) {
      now += 2 * 3_600_000;
      await runGatewaySync({ remote: broken, local }, now);
    }
    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.deadLetterCount).toBe(before + 1);
    expect(state?.pendingPush).toBe(0);
    const [dead] = await queryAsOwner<{ lastErrorKind: string; attempts: number }>(
      `SELECT "lastErrorKind", attempts FROM job_runtime.gateway_push WHERE state = 'DEAD'`,
    );
    expect(dead).toEqual({ lastErrorKind: "REMOTE_UNAVAILABLE", attempts: 48 });
    expect(await remoteDocumentCount(token)).toBe(0);

    // The website is back: the first good run records a success after failures and puts the push back.
    now += 2 * 3_600_000;
    await runGatewaySync({ remote, local }, now);
    now += 2 * 3_600_000;
    await runGatewaySync({ remote, local }, now);
    expect(await remoteDocumentCount(token)).toBe(1);
    expect((await readGatewayStateRow(adminPersistence))?.deadLetterCount).toBe(before);
  });

  it("a push overwrites the remote accepted flag with the local truth", async () => {
    const leadId = await seedLead("Cliente Recusado");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await runGatewaySync({ remote, local }, nextNow());
    // The website recorded an accept click that the CT200 then refused locally (nothing accepted locally).
    await supabase.query(
      `UPDATE public_documents SET accepted_at = now() WHERE token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    await queryAsOwner(
      `SELECT job_runtime.enqueue_gateway_push('QUOTE', ${sqlLiteral(agencyId as string)}::uuid, '${quoteId}'::uuid)`,
    );
    await runGatewaySync({ remote, local }, nextNow());
    const row = await supabase.query<{ accepted_at: Date | null }>(
      `SELECT accepted_at FROM public_documents WHERE token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    expect(row.rows[0]?.accepted_at).toBeNull();
  });

  it("a website accept gets its trip from the admin sweep, and the card moves on", async () => {
    const leadId = await seedLead("Cliente Viagem");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await insertEvent(token, "ACCEPT", {}, new Date().toISOString());
    await runGatewaySync({ remote, local }, nextNow());
    expect(await stageNameOf(leadId)).toBe("Aceite");

    const logs: unknown[] = [];
    const sweep = createGatewayConversionSweep(adminPersistence, (record) => logs.push(record));
    expect(await sweep.run()).toBeGreaterThanOrEqual(1);
    const [trip] = await queryAsOwner<{ tripId: string | null }>(
      `SELECT "convertedTripId"::text AS "tripId" FROM sales.quote WHERE id = '${quoteId}'::uuid`,
    );
    expect(trip?.tripId).not.toBeNull();
    expect(await stageNameOf(leadId)).toBe("Aguarda pagamento e documentos");
    // Nothing left to do for it.
    expect(await sweep.run()).toBe(0);
  });

  it("an accepted quote is pushed with the public payment block, with the agency IBAN when it has one", async () => {
    const leadId = await seedLead("Cliente Pagamento");
    const { token } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    const remotePayload = async (): Promise<Record<string, unknown>> =>
      (
        await supabase.query<{ payload: Record<string, unknown> }>(
          `SELECT payload FROM public_documents WHERE token_hash = decode($1, 'hex')`,
          [hashHex(token)],
        )
      ).rows[0]!.payload;
    await runGatewaySync({ remote, local }, nextNow());
    expect(await remotePayload()).not.toHaveProperty("payment");

    await queryAsOwner(
      `UPDATE organization.agency SET iban = 'PT50000201231234567890154', "paymentInstructions" = 'Indique o numero da proposta.'
        WHERE id = ${sqlLiteral(agencyId as string)}::uuid`,
    );
    await insertEvent(token, "ACCEPT", {}, new Date().toISOString());
    await runGatewaySync({ remote, local }, nextNow());
    await runGatewaySync({ remote, local }, nextNow());
    const payload = await remotePayload();
    expect(payload["payment"]).toMatchObject({
      iban: "PT50000201231234567890154",
      paymentInstructions: "Indique o numero da proposta.",
      currency: expect.stringMatching(/^[A-Z]{3}$/u),
      beneficiary: expect.any(String),
      depositMinor: expect.stringMatching(/^\d+$/u),
    });
    expect(JSON.stringify(payload)).not.toMatch(/supplier|margin|netCost/iu);
  });

  const resetConversionBackoff = (): Promise<unknown> =>
    queryAsOwner(`UPDATE job_runtime.gateway_conversion SET "nextAttemptAt" = 'epoch'`);

  it("a conversion that keeps failing waits between tries, is given up after 5, logs only a kind, and stops counting once the trip exists", async () => {
    const leadId = await seedLead("Cliente Sem Datas");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await insertEvent(token, "ACCEPT", {}, new Date().toISOString());
    await runGatewaySync({ remote, local }, nextNow());
    await queryAsOwner(
      `UPDATE sales.quote SET "startDate" = NULL, "endDate" = NULL WHERE id = '${quoteId}'::uuid`,
    );
    const before = (await readGatewayStateRow(adminPersistence))?.deadLetterCount ?? 0;

    const logs: unknown[] = [];
    const sweep = createGatewayConversionSweep(adminPersistence, (record) => logs.push(record));
    const dates = () =>
      logs.filter((record) => (record as { errorCode?: string }).errorCode === "DATES_REQUIRED");
    await resetConversionBackoff();
    await sweep.run();
    expect(dates()).toHaveLength(1);
    // Backoff: an immediate second pass leaves the quote alone.
    await sweep.run();
    expect(dates()).toHaveLength(1);
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await resetConversionBackoff();
      await sweep.run();
    }
    expect(dates()).toHaveLength(5);
    expect(dates().at(-1)).toMatchObject({ outcome: "GAVE_UP" });
    expect(JSON.stringify(logs)).not.toContain("Cliente Sem Datas");
    const given = await readGatewayStateRow(adminPersistence);
    expect(given?.deadLetterCount).toBe(before + 1);
    expect(given?.oldestDeadLetterAgeSeconds).not.toBeNull();
    expect(await stageNameOf(leadId)).toBe("Aceite");

    // The staff button still works; once the trip exists the quote no longer counts as a dead letter.
    await queryAsOwner(
      `UPDATE sales.quote SET "startDate" = '2027-05-01', "endDate" = '2027-05-03' WHERE id = '${quoteId}'::uuid`,
    );
    await quotes.convertToTrip(editorCookie, quoteId as OpaqueId);
    expect((await readGatewayStateRow(adminPersistence))?.deadLetterCount).toBe(before);
  });

  it("transient database errors in a conversion do not count toward the give-up", async () => {
    const leadId = await seedLead("Cliente Transitorio");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    await insertEvent(token, "ACCEPT", {}, new Date().toISOString());
    await runGatewaySync({ remote, local }, nextNow());
    await owner.query(`
      CREATE FUNCTION trip_ops.gateway_test_deadlock() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'simulated' USING ERRCODE = '40001'; END $$;
      CREATE TRIGGER gateway_test_deadlock BEFORE INSERT ON trip_ops.trip
        FOR EACH ROW EXECUTE FUNCTION trip_ops.gateway_test_deadlock();
    `);
    const logs: unknown[] = [];
    const sweep = createGatewayConversionSweep(adminPersistence, (record) => logs.push(record));
    try {
      for (let attempt = 0; attempt < 7; attempt += 1) {
        await resetConversionBackoff();
        await sweep.run();
      }
    } finally {
      await owner.query(`
        DROP TRIGGER gateway_test_deadlock ON trip_ops.trip;
        DROP FUNCTION trip_ops.gateway_test_deadlock();
      `);
    }
    const [row] = await queryAsOwner<{ attempts: number; failures: number; gaveUp: boolean }>(
      `SELECT attempts, failures, "gaveUp" FROM job_runtime.gateway_conversion WHERE "quoteId" = '${quoteId}'::uuid`,
    );
    expect(row).toEqual({ attempts: 7, failures: 0, gaveUp: false });
    expect(
      logs.every((record) => (record as { errorCode?: string }).errorCode === "TRANSIENT"),
    ).toBe(true);

    await resetConversionBackoff();
    await sweep.run();
    expect(await stageNameOf(leadId)).toBe("Aguarda pagamento e documentos");
  });

  it("a push the website rejects stays dead across recovery runs, while an unreachable-dead one is put back", async () => {
    const leadId = await seedLead("Cliente Veneno Remoto");
    const { token, quoteId } = await sendPoisonedQuote(leadId);
    const local = createPostgresGatewayLocal(localPersistence);
    const before = (await readGatewayStateRow(adminPersistence))?.deadLetterCount ?? 0;
    const rejecting: GatewayRemotePort = {
      ...remote,
      putDocument: async () => {
        throw new GatewayRemoteRejectedError();
      },
    };
    let now = nextNow();
    await runGatewaySync({ remote: rejecting, local }, now);
    for (let attempt = 0; attempt < 47; attempt += 1) {
      now += 2 * 3_600_000;
      await runGatewaySync({ remote: rejecting, local }, now);
    }
    const dead = async () =>
      queryAsOwner<{ state: string; lastErrorKind: string; attempts: number }>(
        `SELECT state, "lastErrorKind", attempts FROM job_runtime.gateway_push WHERE "subjectId" = '${quoteId}'::uuid`,
      );
    expect(await dead()).toEqual([
      { state: "DEAD", lastErrorKind: "REMOTE_REJECTED", attempts: 48 },
    ]);

    // The website goes away for a run, then comes back: the recovery run must not revive the poison.
    const unreachable: GatewayRemotePort = {
      ...remote,
      listSubmissions: async () => {
        throw new Error("connection refused");
      },
    };
    now += 2 * 3_600_000;
    await runGatewaySync({ remote: unreachable, local }, now);
    for (let round = 0; round < 3; round += 1) {
      now += 2 * 3_600_000;
      await runGatewaySync({ remote, local }, now);
    }
    expect(await dead()).toEqual([
      { state: "DEAD", lastErrorKind: "REMOTE_REJECTED", attempts: 48 },
    ]);
    expect(await remoteDocumentCount(token)).toBe(0);
    expect((await readGatewayStateRow(adminPersistence))?.deadLetterCount).toBe(before + 1);
  });

  it("retrying the dead letters re-queues pushes, resets pull counters and gives up-conversions another go", async () => {
    const local = createPostgresGatewayLocal(localPersistence);
    const ref = createUuidV7();
    for (let attempt = 0; attempt < 10; attempt += 1) await local.recordPullFailure("EVENT", ref);
    expect(await local.deadLetterRefs("EVENT")).toContain(ref);
    const leadId = await seedLead("Cliente Retry");
    const { quoteId } = await sendPoisonedQuote(leadId);
    await runGatewaySync({ remote, local }, nextNow());
    await queryAsOwner(
      `SELECT job_runtime.enqueue_gateway_push('QUOTE', ${sqlLiteral(agencyId as string)}::uuid, '${quoteId}'::uuid)`,
    );
    await queryAsOwner(`UPDATE job_runtime.gateway_push SET state = 'DEAD', attempts = 48,
      "lastErrorKind" = 'REMOTE_REJECTED' WHERE "subjectId" = '${quoteId}'::uuid`);
    await queryAsOwner(
      `INSERT INTO job_runtime.gateway_conversion ("quoteId", "agencyId", failures, "gaveUp")
       SELECT id, "agencyId", 5, true FROM sales.quote WHERE id = '${quoteId}'::uuid
       ON CONFLICT ON CONSTRAINT gateway_conversion_pkey DO UPDATE SET failures = 5, "gaveUp" = true`,
    );

    const result = await retryGatewayDeadLetters(adminPersistence);
    expect(result.pushes).toBeGreaterThanOrEqual(1);
    expect(result.pulls).toBeGreaterThanOrEqual(1);
    expect(result.conversions).toBeGreaterThanOrEqual(1);
    expect(await local.deadLetterRefs("EVENT")).not.toContain(ref);
    // The counter restarted: the next failure is the first again.
    expect(await local.recordPullFailure("EVENT", ref)).toBe(false);
    const [push] = await queryAsOwner<{ state: string; attempts: number }>(
      `SELECT state, attempts FROM job_runtime.gateway_push WHERE "subjectId" = '${quoteId}'::uuid`,
    );
    expect(push).toEqual({ state: "PENDING", attempts: 0 });
    const [conversion] = await queryAsOwner<{ gaveUp: boolean; failures: number }>(
      `SELECT "gaveUp", failures FROM job_runtime.gateway_conversion WHERE "quoteId" = '${quoteId}'::uuid`,
    );
    expect(conversion).toEqual({ gaveUp: false, failures: 0 });
    expect((await readGatewayStateRow(adminPersistence))?.pendingPush).toBeGreaterThanOrEqual(1);
  });

  it("dead-letters a pulled row after 10 local failures and then skips it", async () => {
    const local = createPostgresGatewayLocal(localPersistence);
    const ref = createUuidV7();
    for (let attempt = 1; attempt < 10; attempt += 1) {
      expect(await local.recordPullFailure("SUBMISSION", ref)).toBe(false);
    }
    expect(await local.recordPullFailure("SUBMISSION", ref)).toBe(true);
    expect(await local.deadLetterRefs("SUBMISSION")).toContain(ref);
    // Remote listing ignores it, and a malformed ref in the list cannot break the uuid[] cast.
    await insertRemoteSubmission(ref, FORM_SLUG);
    const listed = await remote.listSubmissions(50, [ref, "not-a-uuid"]);
    expect(listed.map((row) => row.id)).not.toContain(ref);
    await supabase.query(`DELETE FROM form_submissions WHERE id = $1::uuid`, [ref]);
  });

  it("purges the website on request, and the worker has no table privilege on the job tables", async () => {
    const local = createPostgresGatewayLocal(localPersistence);
    const result = await runGatewaySync({ remote, local }, nextNow(), { purge: true });
    expect(result.purged).toBe(true);

    const worker = new Client({ host, port, user: "travelos_worker", database: databaseName });
    await worker.connect();
    try {
      for (const table of [
        "job_runtime.gateway_push",
        "job_runtime.gateway_dead_letter",
        "job_runtime.gateway_event_log",
        "sales.lead_customer_comment",
      ]) {
        await expect(worker.query(`SELECT * FROM ${table}`)).rejects.toMatchObject({
          code: "42501",
        });
      }
    } finally {
      await worker.end();
    }
  });
});

// ---------------------------------------------------------------------------------------------------
// Quote pictures (0019): PROPOSAL pictures travel with the snapshot, REFERENCE ones never do
// ---------------------------------------------------------------------------------------------------

const PNG_PICTURE = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const remoteFileIds = async (token: string): Promise<string[]> =>
  (
    await supabase.query<{ id: string }>(
      `SELECT file.id::text AS id
         FROM published_files AS file
         JOIN public_document_files AS link ON link.file_id = file.id
        WHERE link.token_hash = decode($1, 'hex')
        ORDER BY file.id`,
      [hashHex(token)],
    )
  ).rows.map((row) => row.id);

describe.sequential("quote pictures on the website (0019)", () => {
  it("pushes the PROPOSAL pictures of the snapshot, never a REFERENCE print, and follows changes and removal", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "travelos-gateway-images-"));
    try {
      const fileStore = createEncryptedFileStore({ directory, key: Buffer.alloc(32, 9) });
      const images = createPostgresStaffQuoteImageOperations(adminPersistence, {
        sessionResolver,
        fileStore,
        commons: noCommons,
      });
      const leadId = await seedLead("Cliente Imagens");
      const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
        destination: "Porto",
        startDate: "2027-05-01",
        endDate: "2027-05-03",
      });
      const quoteId = quote.id as OpaqueId;
      const withLine = await quotes.addLine(editorCookie, quoteId, {
        section: "BASE",
        line: { category: "ACCOMMODATION", service: "Hotel Porto", pvpMinor: 90000n },
      });
      const upload = async (purpose: "REFERENCE" | "PROPOSAL", extra: Record<string, unknown>) => {
        const created = await images.uploadImage(editorCookie, quoteId, {
          mime: "image/png",
          bytes: PNG_PICTURE,
        });
        if (created === null) throw new Error("quote disappeared");
        if (purpose === "REFERENCE") return created;
        return images.updateImage(editorCookie, quoteId, asOpaqueId(created.id), {
          expectedLockVersion: created.lockVersion,
          patch: { purpose, ...extra },
        });
      };
      const cover = await upload("PROPOSAL", { isCover: true, caption: "Capa" });
      const internal = await upload("REFERENCE", {});
      const internalPatch = await images.updateImage(
        editorCookie,
        quoteId,
        asOpaqueId(internal.id),
        {
          expectedLockVersion: internal.lockVersion,
          patch: { caption: "SEGREDO print interno" },
        },
      );
      const sent = await quotes.sendQuote(editorCookie, quoteId, {
        expectedLockVersion: withLine.quote.lockVersion,
        expiresAt: null,
      });
      const local = createPostgresGatewayLocal(localPersistence, { quoteImageStore: fileStore });

      await runGatewaySync({ remote, local }, nextNow());
      expect(await remoteFileIds(sent.token)).toEqual([cover.id]);
      const stored = await supabase.query<{ mime: string; bytes: Buffer }>(
        `SELECT mime, bytes FROM published_files WHERE id = $1::uuid`,
        [cover.id],
      );
      expect(stored.rows[0]?.mime).toBe("image/png");
      expect(Buffer.from(stored.rows[0]?.bytes ?? []).equals(PNG_PICTURE)).toBe(true);
      const published = await supabase.query<{ payload: unknown }>(
        `SELECT payload FROM public_documents WHERE token_hash = decode($1, 'hex')`,
        [hashHex(sent.token)],
      );
      expect(JSON.stringify(published.rows[0]?.payload)).not.toContain("SEGREDO");
      expect(JSON.stringify(published.rows[0]?.payload)).not.toContain(internal.id);
      // Nothing of the internal print reached the website, under any table.
      expect(
        (await supabase.query(`SELECT 1 FROM published_files WHERE id = $1::uuid`, [internal.id]))
          .rowCount,
      ).toBe(0);

      // A picture marked for the proposal after the send is not in the frozen snapshot: it is not pushed.
      await images.updateImage(editorCookie, quoteId, asOpaqueId(internal.id), {
        expectedLockVersion: internalPatch.lockVersion,
        patch: { purpose: "PROPOSAL" },
      });
      await runGatewaySync({ remote, local }, nextNow());
      expect(await remoteFileIds(sent.token)).toEqual([cover.id]);

      // Taking the cover out of the proposal re-pushes: the website copy goes.
      await images.updateImage(editorCookie, quoteId, asOpaqueId(cover.id), {
        expectedLockVersion: cover.lockVersion,
        patch: { purpose: "REFERENCE", isCover: false },
      });
      await runGatewaySync({ remote, local }, nextNow());
      expect(await remoteFileIds(sent.token)).toEqual([]);
      expect(
        (await supabase.query(`SELECT 1 FROM published_files WHERE id = $1::uuid`, [cover.id]))
          .rowCount,
      ).toBe(0);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("a revoked link is still deleted when its picture file is gone, and a live page is pushed without the lost picture", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "travelos-gateway-images-"));
    try {
      const fileStore = createEncryptedFileStore({ directory, key: Buffer.alloc(32, 9) });
      const images = createPostgresStaffQuoteImageOperations(adminPersistence, {
        sessionResolver,
        fileStore,
        commons: noCommons,
      });
      const local = createPostgresGatewayLocal(localPersistence, { quoteImageStore: fileStore });
      const sendWithCover = async () => {
        const leadId = await seedLead("Cliente Ficheiro Perdido");
        const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
          destination: "Porto",
          startDate: "2027-05-01",
          endDate: "2027-05-03",
        });
        const quoteId = quote.id as OpaqueId;
        const withLine = await quotes.addLine(editorCookie, quoteId, {
          section: "BASE",
          line: { category: "ACCOMMODATION", service: "Hotel Porto", pvpMinor: 90000n },
        });
        const created = await images.uploadImage(editorCookie, quoteId, {
          mime: "image/png",
          bytes: PNG_PICTURE,
        });
        const cover = await images.updateImage(editorCookie, quoteId, asOpaqueId(created!.id), {
          expectedLockVersion: created!.lockVersion,
          patch: { purpose: "PROPOSAL", isCover: true },
        });
        const sent = await quotes.sendQuote(editorCookie, quoteId, {
          expectedLockVersion: withLine.quote.lockVersion,
          expiresAt: null,
        });
        return { quoteId: quoteId as string, cover, token: sent.token };
      };
      const first = await sendWithCover();
      await runGatewaySync({ remote, local }, nextNow());
      expect(await remoteFileIds(first.token)).toEqual([first.cover.id]);

      // The file is lost on the CT200. Revoking the link must still take the page off the website.
      for (const name of await readdir(directory)) await rm(path.join(directory, name));
      await queryAsOwner(
        `UPDATE "sales"."quote_share_link" SET "revokedAt" = now() WHERE "quoteId" = '${first.quoteId}'::uuid`,
      );
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const afterRevoke = await runGatewaySync({ remote, local }, nextNow());
      expect(afterRevoke).toMatchObject({ errors: 0, deadLetters: 0 });
      expect(await remoteDocumentCount(first.token)).toBe(0);
      expect(await remoteFileIds(first.token)).toEqual([]);

      // A live page whose picture file is lost is pushed without that picture; the rest is not blocked.
      const second = await sendWithCover();
      for (const name of await readdir(directory)) await rm(path.join(directory, name));
      const afterLoss = await runGatewaySync({ remote, local }, nextNow());
      logged.mockRestore();
      expect(afterLoss).toMatchObject({ errors: 0, deadLetters: 0 });
      expect(await remoteDocumentCount(second.token)).toBe(1);
      expect(await remoteFileIds(second.token)).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
