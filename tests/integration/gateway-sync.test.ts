import { readFile } from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  asOpaqueId,
  createStaffRequestFormOperations,
  runGatewaySync,
  type GatewayRemotePort,
  type StaffRequestFormOperations,
} from "../../packages/backend-core/src/index.js";
import {
  createPostgresGatewayLocal,
  createPostgresPersistence,
  createPostgresRequestFormRepository,
  createStaffAccessRepository,
  createSupabaseSyncRepository,
  createUuidV7,
  readGatewayStateRow,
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
  setupTripFixtures,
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

let owner: Client;
let supabase: Client;
let localPersistence: PostgresPersistence<Record<string, never>>;
let adminPersistence: PostgresPersistence<Record<string, never>>;
let remote: ReturnType<typeof createSupabaseSyncRepository>;
let formId: string;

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

  it("reimport is idempotent across a crash between the local commit and the remote delete", async () => {
    const remoteId = createUuidV7();
    await insertRemoteSubmission(remoteId, FORM_SLUG);
    const local = createPostgresGatewayLocal(localPersistence);
    let failNextDelete = true;
    const flakyRemote: GatewayRemotePort = {
      listSubmissions: (limit) => remote.listSubmissions(limit),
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
  });
});
