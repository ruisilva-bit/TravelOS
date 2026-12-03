import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DocumentIntegrityError,
  StaffAuthorizationError,
  TripDocumentError,
  asOpaqueId,
  createStaffReadyMessageOperations,
  hashPresentedShareToken,
  runGatewaySync,
  type DocumentFileStore,
  type OpaqueId,
} from "../../packages/backend-core/src/index.js";
import {
  createEncryptedFileStore,
  createPostgresGatewayLocal,
  createPostgresPersistence,
  createPostgresPublicQuoteOperations,
  createPostgresReadyMessageRepository,
  createPostgresStaffDocumentOperations,
  createPostgresStaffPipelineOperations,
  createPostgresStaffQuoteOperations,
  createPostgresStaffTripWorkspaceOperations,
  createShareTokenCrypto,
  createStaffAccessRepository,
  createSupabaseSyncRepository,
  createUuidV7,
  readGatewayStateRow,
  retryGatewayDeadLetters,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import {
  createOwnerClient,
  createStaff,
  host,
  port,
  registrySessionResolver,
  repositoryRoot,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  insertTripWithPrimary,
  persistence as adminFixturePersistence,
  queryAs,
  queryErrorCode,
  readTripSlice,
  repository as fixtureRepository,
  queryAsOwner,
  setupTripFixtures,
  sqlLiteral,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

// Traveller data, encrypted documents and trip documentation (migration 0013), against two real disposable
// databases: the local TravelOS database and an emulated Supabase built from the real exchange SQL.

const SUPABASE_DATABASE = "travelos_documents_supabase";
const GATEWAY_BASE = "https://site.example.test";
const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const shareTokens = createShareTokenCrypto();
const agency = sqlLiteral(agencyId as string);

let owner: Client;
let supabase: Client;
let adminPersistence: PostgresPersistence<Record<string, never>>;
let workerPersistence: PostgresPersistence<Record<string, never>>;
let remote: ReturnType<typeof createSupabaseSyncRepository>;
let store: DocumentFileStore;
let documentsDirectory = "";
let editorCookie = "";
let viewerCookie = "";
let sensitiveCookie = "";
let publisherCookie = "";
let reservationCookie = "";
let fullCookie = "";
let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
let publicQuotes: ReturnType<typeof createPostgresPublicQuoteOperations>;
let pipeline: ReturnType<typeof createPostgresStaffPipelineOperations>;
let documents: ReturnType<typeof createPostgresStaffDocumentOperations>;
let documentsNoGateway: ReturnType<typeof createPostgresStaffDocumentOperations>;

const PDF = (marker: string): Uint8Array =>
  new Uint8Array(Buffer.from(`%PDF-1.4\n${marker}\n%%EOF\n`, "utf8"));
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const hashHex = (token: string): string => {
  const hash = hashPresentedShareToken(shareTokens, token);
  if (hash === null) throw new Error("bad token");
  return Buffer.from(hash).toString("hex");
};

let tick = Date.parse("2026-12-01T09:00:00.000Z");
const nextNow = (): number => {
  tick += 61_000;
  return tick;
};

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
    await readFile(path.join(repositoryRoot, "supabase/migrations/0001_exchange.sql"), "utf8"),
  );
  await supabase.query(`ALTER ROLE travelos_sync LOGIN`);
};

const syncUrl = (): string =>
  `postgres://travelos_sync@localhost:${port}/${SUPABASE_DATABASE}?host=${encodeURIComponent(host)}`;

const local = (withStore: DocumentFileStore | null = store) =>
  createPostgresGatewayLocal(workerPersistence, { documentStore: withStore });
const sync = (withStore: DocumentFileStore | null = store) =>
  runGatewaySync({ remote, local: local(withStore) }, nextNow());

interface Lead {
  readonly leadId: string;
  readonly quoteId: string;
  readonly token: string;
  readonly tripId: string;
}

/** A Lead whose quote was sent and accepted by the customer (the card is in Aguarda pagamento e documentos). */
const acceptedLead = async (label: string): Promise<Lead> => {
  const customerId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO crm.customer (id, "agencyId", "displayName") VALUES ('${customerId}'::uuid, ${agency}::uuid, ${sqlLiteral(label)})`,
  );
  const personId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO crm.person (id, "agencyId", "givenName", "familyName", email)
     VALUES ('${personId}'::uuid, ${agency}::uuid, 'Ana', ${sqlLiteral(label)}, 'docs@example.test')`,
  );
  await queryAsOwner(
    `INSERT INTO crm.customer_person ("agencyId", "customerId", "personId", role, "isPrimary")
     VALUES (${agency}::uuid, '${customerId}'::uuid, '${personId}'::uuid, 'PRIMARY_CONTACT', true)`,
  );
  const leadId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state, "lockVersion", "customerId")
     VALUES ('${leadId}'::uuid, ${agency}::uuid, 'WEBSITE', 'Ana', ${sqlLiteral(label)}, 'OPEN', 1, '${customerId}'::uuid)`,
  );
  const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
    destination: "Porto",
    startDate: "2029-09-01",
    endDate: "2029-09-03",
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
  expect(await publicQuotes.acceptPublicQuote(sent.token, label)).toBe("ACCEPTED");
  const [trip] = await queryAsOwner<{ tripId: string }>(
    `SELECT "convertedTripId"::text AS "tripId" FROM sales.quote WHERE id = '${quote.id}'::uuid`,
  );
  return {
    leadId,
    quoteId: quote.id as string,
    token: sent.token,
    tripId: trip?.tripId ?? "",
  };
};

const stageNameOf = async (leadId: string): Promise<string | undefined> =>
  (
    await queryAsOwner<{ name: string }>(
      `SELECT stage.name FROM sales.lead AS lead
         JOIN sales.pipeline_stage AS stage ON stage.id = lead."stageId"
        WHERE lead.id = '${leadId}'::uuid`,
    )
  )[0]?.name;

const travellerPayload = (surname: string, count = 2) => ({
  travellers: Array.from({ length: count }, (_, index) => ({
    name: index === 0 ? `Ana ${surname}` : `Rui Miguel ${surname}`,
    birthDate: index === 0 ? "1985-03-04" : "1983-11-20",
    nationality: "PT",
    documentType: "PASSPORT",
    documentNumber: `P${1000 + index}XYZ`,
    documentExpiry: "2032-05-01",
  })),
});

const insertEvent = async (
  token: string,
  kind: string,
  payload: unknown,
  clickedAt: string = new Date().toISOString(),
): Promise<string> => {
  const id = createUuidV7();
  await supabase.query(
    `INSERT INTO public_events (id, token_hash, kind, payload, clicked_at)
     VALUES ($1::uuid, decode($2, 'hex'), $3, $4::jsonb, $5::timestamptz)`,
    [id, hashHex(token), kind, JSON.stringify(payload), clickedAt],
  );
  return id;
};

const insertUpload = async (
  token: string,
  index: number,
  bytes: Uint8Array,
  options: { mime?: string; createdAt?: string; filename?: string } = {},
): Promise<string> => {
  const id = createUuidV7();
  await supabase.query(
    `INSERT INTO upload_blobs (id, token_hash, traveller_index, filename, mime, bytes, created_at)
     VALUES ($1::uuid, decode($2, 'hex'), $3, $4, $5, $6, COALESCE($7::timestamptz, now()))`,
    [
      id,
      hashHex(token),
      index,
      options.filename ?? `passaporte-${index}.pdf`,
      options.mime ?? "application/pdf",
      Buffer.from(bytes),
      options.createdAt ?? null,
    ],
  );
  return id;
};

const remoteUploads = async (): Promise<number> =>
  Number(
    (await supabase.query<{ n: string }>(`SELECT count(*)::text AS n FROM upload_blobs`)).rows[0]
      ?.n,
  );

const personsOf = async (leadId: string) =>
  queryAsOwner<{
    givenName: string;
    familyName: string;
    birthDate: string | null;
    nationality: string | null;
    passportNumber: string | null;
    lockVersion: string;
  }>(
    `SELECT person."givenName", person."familyName", person."birthDate"::text AS "birthDate", person.nationality::text AS nationality,
            person."passportNumber", person."lockVersion"::text AS "lockVersion"
       FROM sales.lead_traveller AS traveller
       JOIN crm.person AS person ON person.id = traveller."personId"
      WHERE traveller."leadId" = '${leadId}'::uuid
      ORDER BY traveller."travellerIndex"`,
  );

beforeAll(async () => {
  await setupTripFixtures("travelos_documents_local");
  owner = await createOwnerClient(databaseName);
  adminPersistence = adminFixturePersistence as PostgresPersistence<Record<string, never>>;
  documentsDirectory = await mkdtemp(path.join(os.tmpdir(), "travelos-documents-"));
  store = createEncryptedFileStore({ directory: documentsDirectory, key: randomBytes(32) });

  editorCookie = (
    await createStaff(
      owner,
      sessions,
      "docs-editor",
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
  viewerCookie = (
    await createStaff(
      owner,
      sessions,
      "docs-viewer",
      ["sales.view", "customer.view", "trip.view"],
      {
        agencyId: agencyId as string,
      },
    )
  ).cookie;
  sensitiveCookie = (
    await createStaff(
      owner,
      sessions,
      "docs-sensitive",
      ["sales.view", "traveller.view_sensitive"],
      { agencyId: agencyId as string },
    )
  ).cookie;
  publisherCookie = (
    await createStaff(
      owner,
      sessions,
      "docs-publisher",
      ["trip.view", "trip.edit", "trip.publish", "agency.view", "customer.view", "quote.view"],
      { agencyId: agencyId as string },
    )
  ).cookie;
  reservationCookie = (
    await createStaff(owner, sessions, "docs-reservations", ["trip.view", "reservation.view"], {
      agencyId: agencyId as string,
    })
  ).cookie;
  fullCookie = (
    await createStaff(
      owner,
      sessions,
      "docs-full",
      [
        "agency.view",
        "customer.view",
        "quote.view",
        "quote.send",
        "trip.view",
        "trip.publish",
        "trip.edit",
      ],
      { agencyId: agencyId as string },
    )
  ).cookie;
  quotes = createPostgresStaffQuoteOperations(adminPersistence, {
    sessionResolver,
    shareTokens,
    publicBaseUrl: "https://propostas.test",
  });
  publicQuotes = createPostgresPublicQuoteOperations(adminPersistence, shareTokens);
  pipeline = createPostgresStaffPipelineOperations(adminPersistence, { sessionResolver });
  const readyMessages = createPostgresReadyMessageRepository(adminPersistence, {
    shareTokens,
    lanBaseUrl: "https://propostas.test",
    gatewayPublicBaseUrl: GATEWAY_BASE,
  });
  documents = createPostgresStaffDocumentOperations(adminPersistence, {
    sessionResolver,
    fileStore: store,
    gatewayPublicBaseUrl: GATEWAY_BASE,
    readyMessages,
  });
  documentsNoGateway = createPostgresStaffDocumentOperations(adminPersistence, {
    sessionResolver,
    fileStore: store,
    gatewayPublicBaseUrl: null,
    readyMessages,
  });
  workerPersistence = createPostgresPersistence({
    host,
    port,
    database: databaseName,
    user: "travelos_worker",
    tls: { mode: "DISABLED_LOOPBACK_ONLY" },
    applicationName: "documents-test",
    maxConnections: 3,
  });
  await createEmulatedSupabase();
  remote = createSupabaseSyncRepository(syncUrl());
});

afterAll(async () => {
  await remote?.close();
  await workerPersistence?.destroy();
  await supabase?.end();
  await owner?.end();
  await teardownTripFixtures();
  if (documentsDirectory !== "") await rm(documentsDirectory, { recursive: true, force: true });
});

describe.sequential("traveller data and encrypted documents (0013)", () => {
  it("TRAVELLER_DATA creates and updates the travellers through the protected update, and reuses the primary contact", async () => {
    const lead = await acceptedLead("Matos");
    const eventId = await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Matos"));

    const result = await sync();
    expect(result).toMatchObject({ pulledEvents: 1, errors: 0 });
    expect(
      (await supabase.query(`SELECT 1 FROM public_events WHERE id = $1::uuid`, [eventId])).rowCount,
    ).toBe(0);

    const people = await personsOf(lead.leadId);
    expect(people).toHaveLength(2);
    expect(people[0]).toMatchObject({
      givenName: "Ana",
      familyName: "Matos",
      birthDate: "1985-03-04",
      nationality: "PT",
      passportNumber: "P1000XYZ",
    });
    // Two words in front of the last one: everything but the last word is the given names.
    expect(people[1]).toMatchObject({ givenName: "Rui Miguel", familyName: "Matos" });
    // The first traveller is the customer's primary contact: no duplicate Person, and the CAS bumped its version.
    expect(Number(people[0]?.lockVersion)).toBeGreaterThanOrEqual(1);
    const [count] = await queryAsOwner<{ n: string }>(
      `SELECT count(DISTINCT person.id)::text AS n FROM crm.customer_person AS link
         JOIN crm.person AS person ON person.id = link."personId"
         JOIN sales.lead AS lead ON lead."customerId" = link."customerId"
        WHERE lead.id = '${lead.leadId}'::uuid`,
    );
    expect(count?.n).toBe("2");

    // A second submission updates the same people instead of adding new ones.
    await insertEvent(lead.token, "TRAVELLER_DATA", {
      travellers: [
        { ...travellerPayload("Matos").travellers[0], documentNumber: "P7777NEW" },
        travellerPayload("Matos").travellers[1],
      ],
    });
    await sync();
    const updated = await personsOf(lead.leadId);
    expect(updated).toHaveLength(2);
    expect(updated[0]?.passportNumber).toBe("P7777NEW");
  });

  it("refuses traveller data for a proposal that was not accepted, and still removes the remote event", async () => {
    const customerId = createUuidV7();
    await queryAsOwner(
      `INSERT INTO crm.customer (id, "agencyId", "displayName") VALUES ('${customerId}'::uuid, ${agency}::uuid, 'Sem aceite')`,
    );
    const leadId = createUuidV7();
    await queryAsOwner(
      `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state, "lockVersion", "customerId")
       VALUES ('${leadId}'::uuid, ${agency}::uuid, 'WEBSITE', 'Sem', 'Aceite', 'OPEN', 1, '${customerId}'::uuid)`,
    );
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
      destination: "Faro",
      startDate: "2029-10-01",
      endDate: "2029-10-03",
    });
    const view = await quotes.addLine(editorCookie, quote.id as OpaqueId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel",
        pvpMinor: 5000n,
        netSupplierMinor: 3000n,
      },
    });
    const sent = await quotes.sendQuote(editorCookie, quote.id as OpaqueId, {
      expectedLockVersion: view.quote.lockVersion,
      expiresAt: null,
    });
    await insertEvent(sent.token, "TRAVELLER_DATA", travellerPayload("Aceite"));
    const result = await sync();
    expect(result).toMatchObject({ refusedEvents: 1, errors: 0 });
    expect(await personsOf(leadId)).toHaveLength(0);
  });

  it("stores each upload encrypted at rest: ciphertext differs, it decrypts back, the SHA-256 matches, mode 0600", async () => {
    const lead = await acceptedLead("Cifra");
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Cifra"));
    const secret = PDF("SEGREDO-DO-PASSAPORTE-0042");
    const blobId = await insertUpload(lead.token, 0, secret);

    const result = await sync();
    expect(result).toMatchObject({ pulledBlobs: 1, errors: 0 });
    expect(await remoteUploads()).toBe(0);

    const [row] = await queryAsOwner<{
      storagePath: string;
      sha256: string;
      sizeBytes: number;
      mime: string;
      iv: string;
      tag: string;
    }>(
      `SELECT "storagePath", sha256, "sizeBytes", mime, encode("encryptionIv", 'hex') AS iv, encode("authTag", 'hex') AS tag
         FROM crm.person_document WHERE "remoteBlobId" = '${blobId}'::uuid`,
    );
    if (row === undefined) throw new Error("document row missing");
    expect(row.storagePath).toMatch(/^[0-9a-f-]{36}\.enc$/u);
    expect(row.mime).toBe("application/pdf");
    expect(row.sha256).toBe(createHash("sha256").update(secret).digest("hex"));
    expect(row.iv).toHaveLength(24);
    expect(row.tag).toHaveLength(32);

    const onDisk = await readFile(path.join(documentsDirectory, row.storagePath));
    expect(onDisk.equals(Buffer.from(secret))).toBe(false);
    expect(onDisk.includes(Buffer.from("SEGREDO-DO-PASSAPORTE-0042"))).toBe(false);
    expect((await stat(path.join(documentsDirectory, row.storagePath))).mode & 0o777).toBe(0o600);
    const decrypted = await store.read({
      storagePath: row.storagePath,
      encryptionIv: Buffer.from(row.iv, "hex"),
      authTag: Buffer.from(row.tag, "hex"),
      sha256: row.sha256,
      sizeBytes: row.sizeBytes,
    });
    expect(Buffer.from(decrypted).equals(Buffer.from(secret))).toBe(true);

    // The plaintext is nowhere in the database either. Compared as bytes: IV and tag are random, and a text
    // conversion of random bytes fails whenever one of them is 0x00.
    const [leak] = await queryAsOwner<{ n: string }>(
      `SELECT count(*)::text AS n FROM crm.person_document WHERE position(convert_to('SEGREDO', 'UTF8') IN ("encryptionIv" || "authTag")) > 0`,
    );
    expect(leak?.n).toBe("0");
  });

  it("deposit first, data second, and the other way round, both reach Reservas em curso", async () => {
    // Deposit first.
    const first = await acceptedLead("DepositoPrimeiro");
    await pipeline.markDepositReceived(editorCookie, asOpaqueId(first.leadId));
    expect(await stageNameOf(first.leadId)).toBe("Aguarda pagamento e documentos");
    await insertEvent(first.token, "TRAVELLER_DATA", travellerPayload("DepositoPrimeiro"));
    await insertUpload(first.token, 0, PDF("a0"));
    await sync();
    // One traveller has a document, the other has none: the data is not complete yet.
    expect(await stageNameOf(first.leadId)).toBe("Aguarda pagamento e documentos");
    await insertUpload(first.token, 1, PNG, { mime: "image/png", filename: "cc.png" });
    await sync();
    expect(await stageNameOf(first.leadId)).toBe("Reservas em curso");

    // Data first.
    const second = await acceptedLead("DadosPrimeiro");
    await insertEvent(second.token, "TRAVELLER_DATA", travellerPayload("DadosPrimeiro"));
    await insertUpload(second.token, 0, PDF("b0"));
    await insertUpload(second.token, 1, PDF("b1"));
    await sync();
    expect(await stageNameOf(second.leadId)).toBe("Aguarda pagamento e documentos");
    await pipeline.markDepositReceived(editorCookie, asOpaqueId(second.leadId));
    expect(await stageNameOf(second.leadId)).toBe("Reservas em curso");
  });

  it("keeps an upload on the website until its traveller's data has arrived", async () => {
    const lead = await acceptedLead("Pendente");
    const blobId = await insertUpload(lead.token, 0, PDF("pendente"));
    const first = await sync();
    expect(first).toMatchObject({ pulledBlobs: 0, errors: 0 });
    expect(await remoteUploads()).toBeGreaterThanOrEqual(1);

    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Pendente"));
    const second = await sync();
    expect(second.pulledBlobs).toBeGreaterThanOrEqual(1);
    const stored = await queryAsOwner(
      `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${blobId}'::uuid`,
    );
    expect(stored).toHaveLength(1);
  });

  it("re-validates the type by magic bytes: a fake PNG becomes a dead letter and stays remote", async () => {
    const lead = await acceptedLead("Falso");
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Falso"));
    const fake = await insertUpload(
      lead.token,
      0,
      new Uint8Array(Buffer.from("<html>nao sou png</html>")),
      {
        mime: "image/png",
        filename: "foto.png",
      },
    );
    const result = await sync();
    expect(result.deadLetters).toBe(1);
    const still = await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [fake]);
    expect(still.rowCount).toBe(1);
    // Not stored, no file left behind, and the next run does not count it again.
    expect(
      await queryAsOwner(
        `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${fake}'::uuid`,
      ),
    ).toHaveLength(0);
    expect((await readdir(documentsDirectory)).some((name) => name.startsWith(fake))).toBe(false);
    expect(await sync()).toMatchObject({ deadLetters: 0 });
    await supabase.query(`DELETE FROM upload_blobs WHERE id = $1::uuid`, [fake]);
  });

  it("without the document key the upload pull pauses with a status error and drops nothing", async () => {
    const lead = await acceptedLead("SemChave");
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("SemChave"));
    const blobId = await insertUpload(lead.token, 0, PDF("sem-chave"));

    const paused = await sync(null);
    expect(paused.errors).toBeGreaterThanOrEqual(1);
    // The traveller data itself does not need the key and is applied.
    expect(await personsOf(lead.leadId)).toHaveLength(2);
    expect(
      (await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [blobId])).rowCount,
    ).toBe(1);
    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.lastErrorKind).toBe("DOCUMENT_KEY_MISSING");

    const resumed = await sync();
    expect(resumed.errors).toBe(0);
    expect(
      (await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [blobId])).rowCount,
    ).toBe(0);
    expect((await readGatewayStateRow(adminPersistence))?.lastErrorKind).toBeNull();
  });

  it("shows uploads close to the 30-day purge in the gateway status", async () => {
    const lead = await acceptedLead("Purga");
    // Traveller index 7 never gets data, so this upload stays on the website.
    const created = new Date(tick - 29 * 86_400_000).toISOString();
    const blobId = await insertUpload(lead.token, 7, PDF("quase-purgado"), { createdAt: created });
    await sync();
    const state = await readGatewayStateRow(adminPersistence);
    expect(state?.pendingUploads).toBeGreaterThanOrEqual(1);
    expect(state?.oldestUploadAgeSeconds).toBeGreaterThan(28 * 86_400);
    await supabase.query(`DELETE FROM upload_blobs WHERE id = $1::uuid`, [blobId]);
    await sync();
    expect((await readGatewayStateRow(adminPersistence))?.pendingUploads).toBe(0);
  });
});

describe.sequential("upload paging, stale uploads and link caps", () => {
  it("collects an upload behind more waiting uploads than one batch, and gives up on stale or refused ones", async () => {
    const lead = await acceptedLead("Paginas");
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Paginas"));
    const dayAgo = new Date(tick - 86_400_000).toISOString();
    for (let index = 0; index < 25; index += 1) {
      await insertUpload(lead.token, 9, PDF(`espera-${index}`), { createdAt: dayAgo });
    }
    const stale = await insertUpload(lead.token, 9, PDF("velho"), {
      createdAt: new Date(tick - 8 * 86_400_000).toISOString(),
    });
    const valid = await insertUpload(lead.token, 0, PDF("valido"));
    const result = await sync();
    expect(result.pulledBlobs).toBe(1);
    expect(result.deadLetters).toBe(1);
    expect(
      await queryAsOwner(
        `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${valid}'::uuid`,
      ),
    ).toHaveLength(1);
    // The stale one stays on the website (visible as a dead letter) and is not counted again.
    expect(
      (await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [stale])).rowCount,
    ).toBe(1);
    expect((await sync()).deadLetters).toBe(0);
    await supabase.query(`DELETE FROM upload_blobs WHERE token_hash = decode($1, 'hex')`, [
      hashHex(lead.token),
    ]);

    // A link whose traveller data was refused: its uploads will never find their traveller.
    const refused = await acceptedLead("Recusado");
    const refusedEvent = await insertEvent(refused.token, "TRAVELLER_DATA", { travellers: [] });
    const upload = await insertUpload(refused.token, 0, PDF("recusado"));
    // The refused data itself stays on the website as a dead letter, and so does the upload.
    expect((await sync()).deadLetters).toBe(2);
    await supabase.query(`DELETE FROM public_events WHERE id = $1::uuid`, [refusedEvent]);
    expect(
      (await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [upload])).rowCount,
    ).toBe(1);
    await supabase.query(`DELETE FROM upload_blobs WHERE id = $1::uuid`, [upload]);
  });

  it("refused traveller data stays on the website, warns on the Lead, and a retry applies it again", async () => {
    const lead = await acceptedLead("Recusada");
    const eventId = await insertEvent(lead.token, "TRAVELLER_DATA", { travellers: [] });
    expect((await sync()).deadLetters).toBe(1);
    const remoteCount = async () =>
      (await supabase.query(`SELECT 1 FROM public_events WHERE id = $1::uuid`, [eventId])).rowCount;
    expect(await remoteCount()).toBe(1);
    const warned = await documents.readLeadTravellers(sensitiveCookie, asOpaqueId(lead.leadId));
    expect(warned?.rejectedSubmissions).toBe(1);

    // "Try again" forgets the refusal: the event is applied once more (and refused again here), not skipped.
    const retried = await retryGatewayDeadLetters(adminPersistence);
    expect(retried.pulls).toBeGreaterThanOrEqual(1);
    expect((await sync()).deadLetters).toBe(1);
    expect(await remoteCount()).toBe(1);
    expect(
      (await documents.readLeadTravellers(sensitiveCookie, asOpaqueId(lead.leadId)))
        ?.rejectedSubmissions,
    ).toBe(1);

    // Data that is accepted afterwards clears the warning.
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Recusada"));
    expect((await sync()).errors).toBe(0);
    expect(
      (await documents.readLeadTravellers(sensitiveCookie, asOpaqueId(lead.leadId)))
        ?.rejectedSubmissions,
    ).toBe(0);
    await supabase.query(`DELETE FROM public_events WHERE id = $1::uuid`, [eventId]);
    await retryGatewayDeadLetters(adminPersistence);
  });

  it("never revokes links by itself: it caps active links at ten and refuses the eleventh", async () => {
    const lead = await acceptedLead("Limite");
    const messages = createStaffReadyMessageOperations({
      repository: createPostgresReadyMessageRepository(adminPersistence, {
        shareTokens,
        lanBaseUrl: "https://propostas.test",
        gatewayPublicBaseUrl: GATEWAY_BASE,
      }),
      authorizationRepository: createStaffAccessRepository(adminPersistence),
      sessionResolver,
    });
    // The link sent with the quote plus nine minted ones: ten active links, none revoked.
    for (let index = 0; index < 9; index += 1) {
      await messages.acceptanceMessage(fullCookie, asOpaqueId(lead.leadId));
    }
    await expect(
      messages.acceptanceMessage(fullCookie, asOpaqueId(lead.leadId)),
    ).rejects.toMatchObject({ code: "TOO_MANY_LINKS" });
    const [quoteLinks] = await queryAsOwner<{ active: string; revoked: string }>(
      `SELECT (count(*) FILTER (WHERE "revokedAt" IS NULL))::text AS active,
              (count(*) FILTER (WHERE "revokedAt" IS NOT NULL))::text AS revoked
         FROM sales.quote_share_link WHERE "quoteId" = '${lead.quoteId}'::uuid`,
    );
    expect(quoteLinks).toEqual({ active: "10", revoked: "0" });

    await documents.uploadTripDocument(fullCookie, asOpaqueId(lead.tripId), {
      filename: "a.pdf",
      mime: "application/pdf",
      bytes: PDF("limite"),
    });
    for (let index = 0; index < 10; index += 1) {
      await documents.publishTripDocuments(fullCookie, asOpaqueId(lead.tripId));
    }
    await expect(
      documents.publishTripDocuments(fullCookie, asOpaqueId(lead.tripId)),
    ).rejects.toMatchObject({ code: "TOO_MANY_LINKS" });
    const [tripLinks] = await queryAsOwner<{ active: string; revoked: string }>(
      `SELECT (count(*) FILTER (WHERE "revokedAt" IS NULL))::text AS active,
              (count(*) FILTER (WHERE "revokedAt" IS NOT NULL))::text AS revoked
         FROM trip_ops.trip_docs_link WHERE "tripId" = '${lead.tripId}'::uuid`,
    );
    expect(tripLinks).toEqual({ active: "10", revoked: "0" });
    // The file is stored once on the website, whatever the number of links.
    await sync();
    const remoteRows = await supabase.query<{ files: number; links: number }>(
      `SELECT (SELECT count(*) FROM published_files)::int AS files, (SELECT count(*) FROM public_document_files)::int AS links`,
    );
    expect(remoteRows.rows[0]).toEqual({ files: 1, links: 10 });
    // Clean up: the other suites expect an empty website.
    await documents.unpublishTripDocuments(fullCookie, asOpaqueId(lead.tripId));
    await sync();
  });

  it("gives an acceptance-message link the trip-end floor (trip end + 30 days), capped at 1100 days", async () => {
    const lead = await acceptedLead("Vida");
    await queryAsOwner(
      `UPDATE "sales"."quote" SET "startDate" = (clock_timestamp() AT TIME ZONE 'UTC')::date + 400, "endDate" = (clock_timestamp() AT TIME ZONE 'UTC')::date + 400 WHERE id = '${lead.quoteId}'::uuid`,
    );
    const messages = createStaffReadyMessageOperations({
      repository: createPostgresReadyMessageRepository(adminPersistence, {
        shareTokens,
        lanBaseUrl: "https://propostas.test",
        gatewayPublicBaseUrl: GATEWAY_BASE,
      }),
      authorizationRepository: createStaffAccessRepository(adminPersistence),
      sessionResolver,
    });
    await messages.acceptanceMessage(fullCookie, asOpaqueId(lead.leadId));
    const [minted] = await queryAsOwner<{ floorOk: boolean; capOk: boolean }>(
      `SELECT link."expiresAt" >= ((quote."endDate" + 30)::timestamp AT TIME ZONE 'UTC') AS "floorOk",
              link."expiresAt" <= link."createdAt" + interval '1100 days' AS "capOk"
         FROM "sales"."quote_share_link" AS link
         JOIN "sales"."quote" AS quote ON quote.id = link."quoteId" AND quote."agencyId" = link."agencyId"
        WHERE link."quoteId" = '${lead.quoteId}'::uuid
        ORDER BY link."createdAt" DESC
        LIMIT 1`,
    );
    expect(minted).toEqual({ floorOk: true, capOk: true });
  });

  it("judges a link at the website's time: the first link still works after many were minted, and a revoked one still counts for what happened before", async () => {
    const lead = await acceptedLead("Validade");
    const messages = createStaffReadyMessageOperations({
      repository: createPostgresReadyMessageRepository(adminPersistence, {
        shareTokens,
        lanBaseUrl: "https://propostas.test",
        gatewayPublicBaseUrl: GATEWAY_BASE,
      }),
      authorizationRepository: createStaffAccessRepository(adminPersistence),
      sessionResolver,
    });
    for (let index = 0; index < 6; index += 1) {
      await messages.acceptanceMessage(fullCookie, asOpaqueId(lead.leadId));
    }
    // An event and an upload made on the very first link still apply.
    const first = await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Validade"));
    const early = await insertUpload(lead.token, 0, PDF("primeiro-link"));
    await sync();
    expect(await personsOf(lead.leadId)).toHaveLength(2);
    expect(
      await queryAsOwner(
        `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${early}'::uuid`,
      ),
    ).toHaveLength(1);
    expect(
      (await supabase.query(`SELECT 1 FROM public_events WHERE id = $1::uuid`, [first])).rowCount,
    ).toBe(0);

    // The link is revoked an hour ago. What the customer did before that still counts, even if collected now.
    await queryAsOwner(
      `UPDATE sales.quote_share_link SET "revokedAt" = now() - interval '1 hour'
        WHERE encode("tokenHash", 'hex') = '${hashHex(lead.token)}'`,
    );
    const hour = 3_600_000;
    const before = await insertUpload(lead.token, 1, PDF("antes-da-revogacao"), {
      createdAt: new Date(Date.now() - 3 * hour).toISOString(),
    });
    const after = await insertUpload(lead.token, 1, PDF("depois-da-revogacao"));
    await insertEvent(
      lead.token,
      "TRAVELLER_DATA",
      travellerPayload("Validade"),
      new Date(Date.now() - 2 * hour).toISOString(),
    );
    const late = await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Validade"));
    const result = await sync();
    expect(result.refusedEvents).toBe(1);
    expect(result.deadLetters).toBe(1);
    expect(
      await queryAsOwner(
        `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${before}'::uuid`,
      ),
    ).toHaveLength(1);
    expect(
      await queryAsOwner(
        `SELECT 1 FROM crm.person_document WHERE "remoteBlobId" = '${after}'::uuid`,
      ),
    ).toHaveLength(0);
    // The refused ones are kept or logged, not silently applied.
    expect(
      (await supabase.query(`SELECT 1 FROM upload_blobs WHERE id = $1::uuid`, [after])).rowCount,
    ).toBe(1);
    expect(
      (await supabase.query(`SELECT 1 FROM public_events WHERE id = $1::uuid`, [late])).rowCount,
    ).toBe(0);
    await supabase.query(`DELETE FROM upload_blobs WHERE id = $1::uuid`, [after]);
  });
});

describe.sequential("admin read of traveller documents", () => {
  let lead: Lead;
  let documentId = "";

  beforeAll(async () => {
    lead = await acceptedLead("Leitura");
    await insertEvent(lead.token, "TRAVELLER_DATA", travellerPayload("Leitura"));
    await insertUpload(lead.token, 0, PDF("leitura-0"));
    await sync();
    const [row] = await queryAsOwner<{ id: string }>(
      `SELECT id::text AS id FROM crm.person_document WHERE "leadId" = '${lead.leadId}'::uuid`,
    );
    documentId = row?.id ?? "";
  });

  it("lists travellers and documents only with traveller.view_sensitive, and downloads the decrypted bytes", async () => {
    const travellers = await documents.readLeadTravellers(sensitiveCookie, asOpaqueId(lead.leadId));
    expect(travellers?.expected).toBe(2);
    expect(travellers?.complete).toBe(false);
    expect(travellers?.travellers[0]).toMatchObject({
      givenName: "Ana",
      documentNumber: "P1000XYZ",
      complete: true,
    });
    expect(travellers?.travellers[1]).toMatchObject({ complete: false, documents: [] });
    expect(travellers?.travellers[0]?.documents).toHaveLength(1);

    const download = await documents.downloadPersonDocument(
      sensitiveCookie,
      asOpaqueId(documentId),
    );
    expect(Buffer.from(download?.bytes ?? []).toString("utf8")).toContain("leitura-0");
    expect(download?.mime).toBe("application/pdf");

    // Without the sensitive permission the list and the download are refused.
    await expect(
      documents.readLeadTravellers(viewerCookie, asOpaqueId(lead.leadId)),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    await expect(
      documents.downloadPersonDocument(viewerCookie, asOpaqueId(documentId)),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
  });

  it("fails the integrity check on a changed file and on a changed checksum, without returning bytes", async () => {
    const [stored] = await queryAsOwner<{ storagePath: string }>(
      `SELECT "storagePath" FROM crm.person_document WHERE id = '${documentId}'::uuid`,
    );
    const file = path.join(documentsDirectory, stored?.storagePath ?? "");
    const original = await readFile(file);
    const tampered = Buffer.from(original);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    await writeFile(file, tampered);
    await expect(
      documents.downloadPersonDocument(sensitiveCookie, asOpaqueId(documentId)),
    ).rejects.toBeInstanceOf(DocumentIntegrityError);
    await writeFile(file, original);

    await queryAsOwner(
      `UPDATE crm.person_document SET sha256 = '${"0".repeat(64)}' WHERE id = '${documentId}'::uuid`,
    );
    await expect(
      documents.downloadPersonDocument(sensitiveCookie, asOpaqueId(documentId)),
    ).rejects.toBeInstanceOf(DocumentIntegrityError);
  });
});

describe.sequential("trip documentation", () => {
  let lead: Lead;

  beforeAll(async () => {
    lead = await acceptedLead("Documentacao");
    await queryAsOwner(
      `INSERT INTO sales.pipeline_automation ("agencyId", event, "stageId")
       SELECT ${agency}::uuid, 'TRIP_DOCS_PUBLISHED', stage.id FROM sales.pipeline_stage AS stage
        WHERE stage."agencyId" = ${agency}::uuid AND stage.name = 'Em viagem'`,
    );
  });

  it("encrypts uploaded vouchers, checks type and size by content, and lists them", async () => {
    const voucher = PDF("VOUCHER-HOTEL-SECRETO");
    const created = await documents.uploadTripDocument(publisherCookie, asOpaqueId(lead.tripId), {
      filename: "../voucher hotel.pdf",
      mime: "application/pdf",
      bytes: voucher,
    });
    expect(created?.filename).toBe("voucher hotel.pdf");
    const raw = await readFile(path.join(documentsDirectory, `${created?.id}.enc`));
    expect(raw.includes(Buffer.from("VOUCHER-HOTEL-SECRETO"))).toBe(false);

    await expect(
      documents.uploadTripDocument(publisherCookie, asOpaqueId(lead.tripId), {
        filename: "x.pdf",
        mime: "application/pdf",
        bytes: new Uint8Array(Buffer.from("<html></html>")),
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
    await expect(
      documents.uploadTripDocument(publisherCookie, asOpaqueId(lead.tripId), {
        filename: "x.png",
        mime: "image/png",
        bytes: voucher,
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE", reason: "TYPE_MISMATCH" });
    await expect(
      documents.uploadTripDocument(publisherCookie, asOpaqueId(lead.tripId), {
        filename: "grande.pdf",
        mime: "application/pdf",
        bytes: new Uint8Array(10 * 1024 * 1024 + 1).fill(0x25),
      }),
    ).rejects.toMatchObject({ code: "INVALID_FILE", reason: "TOO_LARGE" });
    await expect(
      documents.uploadTripDocument(viewerCookie, asOpaqueId(lead.tripId), {
        filename: "x.pdf",
        mime: "application/pdf",
        bytes: voucher,
      }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);

    const listing = await documents.listTripDocuments(publisherCookie, asOpaqueId(lead.tripId));
    expect(listing?.documents).toHaveLength(1);
    expect(listing?.activeLinks).toBe(0);
    const download = await documents.downloadTripDocument(
      publisherCookie,
      asOpaqueId(lead.tripId),
      asOpaqueId(created?.id ?? ""),
    );
    expect(Buffer.from(download?.bytes ?? []).equals(Buffer.from(voucher))).toBe(true);
  });

  it("refuses to publish without the website or without documents", async () => {
    await expect(
      documentsNoGateway.publishTripDocuments(publisherCookie, asOpaqueId(lead.tripId)),
    ).rejects.toMatchObject({ code: "GATEWAY_REQUIRED" });
    const empty = await acceptedLead("SemDocumentos");
    await expect(
      documents.publishTripDocuments(publisherCookie, asOpaqueId(empty.tripId)),
    ).rejects.toBeInstanceOf(TripDocumentError);
  });

  it("publishes: pushes the decrypted files, answers with the link and message, and fires TRIP_DOCS_PUBLISHED", async () => {
    const published = await documents.publishTripDocuments(
      publisherCookie,
      asOpaqueId(lead.tripId),
    );
    if (published === null) throw new Error("publication missing");
    expect(published.url.startsWith(`${GATEWAY_BASE}/p/#`)).toBe(true);
    expect(published.message?.text).toContain(published.url);
    expect(published.message?.text).toContain("Olá Ana,");
    expect(await stageNameOf(lead.leadId)).toBe("Em viagem");

    const token = published.url.split("#")[1] ?? "";
    // Only the hash is stored.
    const [stored] = await queryAsOwner<{ n: string }>(
      `SELECT count(*)::text AS n FROM trip_ops.trip_docs_link WHERE encode("tokenHash", 'hex') = '${hashHex(token)}'`,
    );
    expect(stored?.n).toBe("1");

    const result = await sync();
    expect(result.errors).toBe(0);
    const page = await supabase.query<{
      kind: string;
      payload: { trip: { title: string }; files: { filename: string }[] };
    }>(`SELECT kind, payload FROM public_documents WHERE token_hash = decode($1, 'hex')`, [
      hashHex(token),
    ]);
    expect(page.rows[0]?.kind).toBe("TRIP_DOCS");
    expect(page.rows[0]?.payload.files.map((file) => file.filename)).toEqual(["voucher hotel.pdf"]);
    const files = await supabase.query<{ bytes: Buffer }>(
      `SELECT file.bytes FROM published_files AS file
         JOIN public_document_files AS link ON link.file_id = file.id
        WHERE link.token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    expect(files.rows).toHaveLength(1);
    expect(files.rows[0]?.bytes.toString("utf8")).toContain("VOUCHER-HOTEL-SECRETO");
    // Nothing internal went along.
    expect(JSON.stringify(page.rows[0]?.payload)).not.toMatch(/supplier|netSupplier|internal/iu);

    // A later upload is pushed without publishing again; a second link serves the same files.
    const second = await documents.uploadTripDocument(publisherCookie, asOpaqueId(lead.tripId), {
      filename: "bilhete.png",
      mime: "image/png",
      bytes: PNG,
    });
    expect(second).not.toBeNull();
    await sync();
    const again = await supabase.query(
      `SELECT 1 FROM public_document_files WHERE token_hash = decode($1, 'hex')`,
      [hashHex(token)],
    );
    expect(again.rowCount).toBe(2);
  });

  it("pushes the page again when the trip title, dates or itinerary lines change", async () => {
    const titles = async (): Promise<(string | undefined)[]> =>
      (
        await supabase.query<{ title: string }>(
          `SELECT payload -> 'trip' ->> 'title' AS title FROM public_documents WHERE kind = 'TRIP_DOCS'`,
        )
      ).rows.map((row) => row.title);
    expect(await titles()).toHaveLength(1);
    await queryAsOwner(
      `UPDATE trip_ops.trip SET title = 'Título alterado depois' WHERE id = '${lead.tripId}'::uuid`,
    );
    expect((await sync()).errors).toBe(0);
    expect(await titles()).toEqual(["Título alterado depois"]);
  });

  it("prepares the trip documents message with a fresh link once published", async () => {
    const messages = createStaffReadyMessageOperations({
      repository: createPostgresReadyMessageRepository(adminPersistence, {
        shareTokens,
        lanBaseUrl: "https://propostas.test",
        gatewayPublicBaseUrl: GATEWAY_BASE,
      }),
      authorizationRepository: createStaffAccessRepository(adminPersistence),
      sessionResolver,
    });
    const message = await messages.tripDocsMessage(publisherCookie, asOpaqueId(lead.leadId));
    expect(message.text).toContain(`${GATEWAY_BASE}/p/#`);
    expect(message.text).toContain("documentação da sua viagem");
    const [links] = await queryAsOwner<{ n: string }>(
      `SELECT count(*)::text AS n FROM trip_ops.trip_docs_link WHERE "tripId" = '${lead.tripId}'::uuid AND "revokedAt" IS NULL`,
    );
    expect(links?.n).toBe("2");
  });

  it("unpublish revokes every link and removes the page and its files from the website", async () => {
    const result = await documents.unpublishTripDocuments(publisherCookie, asOpaqueId(lead.tripId));
    expect(result?.revoked).toBe(2);
    const sweep = await sync();
    expect(sweep.errors).toBe(0);
    const pages = await supabase.query(`SELECT 1 FROM public_documents WHERE kind = 'TRIP_DOCS'`);
    const files = await supabase.query(`SELECT 1 FROM published_files`);
    expect(pages.rowCount).toBe(0);
    expect(files.rowCount).toBe(0);
  });

  it("deleting a document removes its encrypted file", async () => {
    const listing = await documents.listTripDocuments(publisherCookie, asOpaqueId(lead.tripId));
    const first = listing?.documents[0];
    if (first === undefined) throw new Error("no document");
    expect(
      await documents.deleteTripDocument(publisherCookie, asOpaqueId(lead.tripId), first.id),
    ).toBe(true);
    expect((await readdir(documentsDirectory)).includes(`${first.id}.enc`)).toBe(false);
    expect(
      await documents.deleteTripDocument(publisherCookie, asOpaqueId(lead.tripId), first.id),
    ).toBe(false);
  });
});

describe.sequential("trip slice and workspace", () => {
  it("reads a trip without flights, accommodations, reservations or supplier costs", async () => {
    const tripId = createUuidV7();
    await insertTripWithPrimary({
      tripId,
      personId: createUuidV7(),
      travellerId: createUuidV7(),
      title: "Viagem Vazia",
    });
    const slice = await readTripSlice(fixtureRepository, agencyId, asOpaqueId(tripId));
    if (slice === null) throw new Error("trip slice missing");
    expect(slice.flights).toEqual([]);
    expect(slice.accommodations).toEqual([]);
    expect(slice.reservations).toEqual([]);
    expect(slice.supplierCosts).toEqual([]);
    expect(slice.trip.title).toBe("Viagem Vazia");
  });

  it("returns the reservations in the trip workspace only to staff who also have reservation.view", async () => {
    const lead = await acceptedLead("Reservas");
    const workspaces = createPostgresStaffTripWorkspaceOperations(
      adminPersistence,
      sessionResolver,
    );
    const withPermission = await workspaces.readTripWorkspace(
      reservationCookie,
      asOpaqueId(lead.tripId),
    );
    expect(withPermission?.reservations?.length).toBeGreaterThan(0);
    expect(Object.keys(withPermission?.reservations?.[0] ?? {}).toSorted()).toEqual([
      "id",
      "lockVersion",
      "state",
      "supplierName",
      "supplierReference",
    ]);
    expect(withPermission?.reservations?.[0]).toMatchObject({ state: "PROVISIONAL" });
    // trip.view alone: the field is absent.
    const without = await workspaces.readTripWorkspace(viewerCookie, asOpaqueId(lead.tripId));
    expect(without?.trip.id).toBe(lead.tripId);
    expect(without?.reservations).toBeUndefined();
  });
});

describe.sequential("database privileges of the new tables", () => {
  it("gives the worker no table privilege on documents, travellers or trip links, and the admin runtime no direct write", async () => {
    for (const table of [
      "crm.person_document",
      "sales.lead_traveller",
      "trip_ops.trip_document",
      "trip_ops.trip_docs_link",
    ]) {
      expect(
        await queryErrorCode(() => queryAs("travelos_worker", `SELECT 1 FROM ${table} LIMIT 1`)),
      ).toBe("42501");
    }
    expect(
      await queryErrorCode(() =>
        queryAs("travelos_admin_api", `UPDATE crm.person_document SET filename = 'x'`),
      ),
    ).toBe("42501");
    expect(
      await queryErrorCode(() => queryAs("travelos_admin_api", `DELETE FROM sales.lead_traveller`)),
    ).toBe("42501");
    expect(
      await queryErrorCode(() =>
        queryAs("travelos_admin_api", `UPDATE trip_ops.trip_docs_link SET "expiresAt" = now()`),
      ),
    ).toBe("42501");
    expect(
      await queryErrorCode(() =>
        queryAs("travelos_worker", `SELECT * FROM integration.read_gateway_sync_state()`),
      ),
    ).toBe("42501");
  });
});
