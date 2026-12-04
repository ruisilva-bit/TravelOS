import { randomUUID } from "node:crypto";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clientFor,
  createDatabase,
  createStaff,
  createOwnerClient,
  migrateToHead,
  productionChain,
  queryErrorCode,
  readChainManifest,
  requireHarness,
  runMigrationChain,
  targetFor,
  workRoot,
  type MigrationChain,
} from "./helpers/postgres.js";

const freshDatabaseName = "travelos_pipeline";
const legacyDatabaseName = "travelos_pipeline_legacy";
const freshAgencyId = "019d0000-0000-7000-8000-000000000001";
const secondAgencyId = "019d0000-0000-7000-8000-000000000002";
const legacyAgencyId = "019d0000-0000-7000-8000-000000000003";

/** Default stages of spec section 5, in order. Names are pt-PT and must match the spec verbatim. */
const DEFAULT_STAGES: readonly (readonly [string, string])[] = [
  ["Novo pedido", "NOVO"],
  ["Em orçamentação", "EM_TRABALHO"],
  ["Proposta enviada", "A_ESPERA_CLIENTE"],
  ["A reformular", "EM_TRABALHO"],
  ["Aceite", "GANHO"],
  ["Sem resposta", "PERDIDO"],
  ["Não quer", "PERDIDO"],
  ["Aguarda pagamento e documentos", "EM_OPERACAO"],
  ["Reservas em curso", "EM_OPERACAO"],
  ["Pronto a viajar", "EM_OPERACAO"],
  ["Em viagem", "EM_OPERACAO"],
  ["Concluída", "CONCLUIDO"],
];

/** Automation event to target stage name. TRIP_DOCS_PUBLISHED has no natural stage and stays unset. */
const DEFAULT_AUTOMATIONS: readonly (readonly [string, string | null])[] = [
  ["REQUEST_IMPORTED", "Novo pedido"],
  ["QUOTE_CREATED", "Em orçamentação"],
  ["QUOTE_SENT", "Proposta enviada"],
  ["CUSTOMER_REQUESTED_CHANGES", "A reformular"],
  ["CUSTOMER_ACCEPTED", "Aceite"],
  ["QUOTE_EXPIRED", "Sem resposta"],
  ["MARKED_LOST", "Não quer"],
  ["READY_FOR_BOOKING", "Reservas em curso"],
  ["RESERVATIONS_CONFIRMED", "Pronto a viajar"],
  ["TRIP_DOCS_PUBLISHED", null],
  ["TRIP_STARTED", "Em viagem"],
  ["TRIP_ENDED", "Concluída"],
];

const DEFAULT_LOST_REASONS = [
  "Preço",
  "Datas",
  "Escolheu outra agência",
  "Desistiu",
  "Sem resposta",
];

let admin: Client | undefined;
let worker: Client | undefined;
let owner: Client | undefined;
let legacy: Client | undefined;
let legacyLeadIds = { open: "", qualified: "", disqualified: "", accepted: "" };

const adminQuery = async <Row extends Record<string, unknown>>(
  text: string,
  values: readonly unknown[] = [],
): Promise<readonly Row[]> => (await admin!.query<Row>(text, [...values])).rows;

const ownerQuery = async <Row extends Record<string, unknown>>(
  text: string,
  values: readonly unknown[] = [],
): Promise<readonly Row[]> => (await owner!.query<Row>(text, [...values])).rows;

const stageNamesFor = async (
  agencyId: string,
): Promise<readonly { name: string; type: string }[]> =>
  adminQuery<{ name: string; type: string }>(
    `SELECT name, type FROM sales.pipeline_stage
      WHERE "agencyId" = $1::uuid AND NOT archived
      ORDER BY position`,
    [agencyId],
  );

const stageIdByName = async (agencyId: string, name: string): Promise<string> => {
  const rows = await adminQuery<{ id: string }>(
    `SELECT id FROM sales.pipeline_stage WHERE "agencyId" = $1::uuid AND name = $2`,
    [agencyId, name],
  );
  if (rows[0] === undefined) throw new Error(`No stage named ${name}`);
  return rows[0].id;
};

const leadStageName = async (leadId: string): Promise<string | undefined> =>
  (
    await adminQuery<{ name: string }>(
      `SELECT stage.name FROM sales.lead AS lead
         JOIN sales.pipeline_stage AS stage ON stage.id = lead."stageId"
        WHERE lead.id = $1::uuid`,
      [leadId],
    )
  )[0]?.name;

const insertLeadAsAdmin = async (
  agencyId: string,
  leadId: string,
  state = "OPEN",
): Promise<void> => {
  await admin!.query(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state)
     VALUES ($1::uuid, $2::uuid, 'PHONE', 'Ana', 'Lopes', $3)`,
    [leadId, agencyId, state],
  );
};

const randomUuid = (): string => randomUUID();

beforeAll(async () => {
  requireHarness();
  await mkdir(workRoot, { recursive: true });

  // Legacy database: migrated only to 0005, with leads in every old state, so 0006 backfills them.
  createDatabase(legacyDatabaseName);
  const manifest = await readChainManifest();
  const legacyDirectory = path.join(workRoot, "pipeline-legacy-chain");
  await mkdir(legacyDirectory, { recursive: true });
  for (const { file } of manifest.migrations.slice(0, 5)) {
    await copyFile(path.join(productionChain.directory, file), path.join(legacyDirectory, file));
  }
  const legacyManifestPath = path.join(legacyDirectory, "checksums.json");
  await writeFile(
    legacyManifestPath,
    `${JSON.stringify({ ...manifest, migrations: manifest.migrations.slice(0, 5) }, null, 2)}\n`,
  );
  const legacyChain: MigrationChain = {
    directory: legacyDirectory,
    checksumManifestPath: legacyManifestPath,
  };
  const pre = await runMigrationChain(targetFor(legacyDatabaseName), legacyChain);
  expect(pre.currentVersion).toBe("0005_agency_profile");

  legacy = await createOwnerClient(legacyDatabaseName);
  await legacy.query(
    `INSERT INTO organization.agency (id, "bootstrapReference", slug) VALUES ($1::uuid, 'pipeline-legacy', 'pipeline-legacy')`,
    [legacyAgencyId],
  );
  const legacyCustomerId = randomUuid();
  await legacy.query(
    `INSERT INTO crm.customer (id, "agencyId", "displayName") VALUES ($1::uuid, $2::uuid, 'Cliente Legado')`,
    [legacyCustomerId, legacyAgencyId],
  );
  const legacyLeads = {
    open: randomUuid(),
    qualified: randomUuid(),
    disqualified: randomUuid(),
    accepted: randomUuid(),
  };
  legacyLeadIds = legacyLeads;
  await legacy.query(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state)
     VALUES ($1::uuid, $2::uuid, 'PHONE', 'Aberto', 'Legado', 'OPEN')`,
    [legacyLeads.open, legacyAgencyId],
  );
  await legacy.query(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state, "qualifiedCustomerId", "customerId", "closedAt")
     VALUES ($1::uuid, $2::uuid, 'PHONE', 'Qualificado', 'Legado', 'QUALIFIED', $3::uuid, $3::uuid, now())`,
    [legacyLeads.qualified, legacyAgencyId, legacyCustomerId],
  );
  await legacy.query(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state, "disqualificationReason", "closedAt")
     VALUES ($1::uuid, $2::uuid, 'PHONE', 'Desqualificado', 'Legado', 'DISQUALIFIED', 'NOT_INTERESTED', now())`,
    [legacyLeads.disqualified, legacyAgencyId],
  );
  await legacy.query(
    `INSERT INTO sales.lead (id, "agencyId", source, "contactGivenName", "contactFamilyName", state, "qualifiedCustomerId", "customerId", "closedAt")
     VALUES ($1::uuid, $2::uuid, 'PHONE', 'Aceite', 'Legado', 'QUALIFIED', $3::uuid, $3::uuid, now())`,
    [legacyLeads.accepted, legacyAgencyId, legacyCustomerId],
  );
  const legacyStaff = await createStaff(legacy, new Map(), "legacy", [], {
    agencyId: legacyAgencyId,
  });
  await legacy.query(
    `INSERT INTO sales.quote (id, "agencyId", "customerId", "leadId", number, title, state, "createdByStaffPrincipalId")
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'ORC-2026-0001', 'Aceite legado', 'ACCEPTED', $5)`,
    [randomUuid(), legacyAgencyId, legacyCustomerId, legacyLeads.accepted, legacyStaff.principalId],
  );
  await legacy.end();
  legacy = undefined;

  // Fresh database: full chain. The root Agency is created by bootstrap after the migrations.
  createDatabase(freshDatabaseName);
  await migrateToHead(freshDatabaseName, {
    agencyId: freshAgencyId,
    bootstrapReference: "pipeline-fresh",
    slug: "pipeline-fresh",
  });
  admin = await clientFor("travelos_admin_api", freshDatabaseName);
  worker = await clientFor("travelos_worker", freshDatabaseName);
  owner = await createOwnerClient(freshDatabaseName);
  await owner.query('DROP INDEX "organization"."agency_single_root_idx"');
  await owner.query(
    `INSERT INTO organization.agency (id, "bootstrapReference", slug) VALUES ($1::uuid, 'pipeline-second', 'pipeline-second')`,
    [secondAgencyId],
  );
});

afterAll(async () => {
  await Promise.allSettled([admin?.end(), worker?.end(), owner?.end(), legacy?.end()]);
});

describe("default pipeline seeding", () => {
  it("seeds the default stages in order for the root Agency created by bootstrap", async () => {
    const stages = await stageNamesFor(freshAgencyId);
    expect(stages.map(({ name, type }) => [name, type])).toEqual(DEFAULT_STAGES);
  });

  it("seeds the default stages for an Agency created after migration (AFTER INSERT trigger)", async () => {
    const stages = await stageNamesFor(secondAgencyId);
    expect(stages.map(({ name, type }) => [name, type])).toEqual(DEFAULT_STAGES);
  });

  it("maps each automation event to its default stage and leaves TRIP_DOCS_PUBLISHED unset", async () => {
    for (const agencyId of [freshAgencyId, secondAgencyId]) {
      const rows = await adminQuery<{ event: string; name: string }>(
        `SELECT automation.event, stage.name
           FROM sales.pipeline_automation AS automation
           JOIN sales.pipeline_stage AS stage
             ON stage.id = automation."stageId" AND stage."agencyId" = automation."agencyId"
          WHERE automation."agencyId" = $1::uuid`,
        [agencyId],
      );
      const byEvent = new Map(rows.map((row) => [row.event, row.name]));
      for (const [event, stageName] of DEFAULT_AUTOMATIONS) {
        expect(byEvent.get(event)).toBe(stageName ?? undefined);
      }
      expect(rows).toHaveLength(DEFAULT_AUTOMATIONS.filter(([, stage]) => stage !== null).length);
    }
  });

  it("seeds the five default lost reasons in order", async () => {
    const reasons = await adminQuery<{ label: string }>(
      `SELECT label FROM sales.lost_reason WHERE "agencyId" = $1::uuid AND NOT archived ORDER BY position`,
      [freshAgencyId],
    );
    expect(reasons.map(({ label }) => label)).toEqual(DEFAULT_LOST_REASONS);
  });
});

describe("legacy lead backfill", () => {
  it("maps OPEN, QUALIFIED, DISQUALIFIED and ACCEPTED-quote leads to their stages", async () => {
    const migrated = await runMigrationChain(targetFor(legacyDatabaseName), productionChain);
    expect(migrated.currentVersion).toBe("0018_quote_catalog_templates");
    const check = await clientFor("travelos_admin_api", legacyDatabaseName);
    try {
      const rows = (
        await check.query<{ id: string; name: string; state: string }>(
          `SELECT lead.id, stage.name, lead.state
             FROM sales.lead AS lead JOIN sales.pipeline_stage AS stage ON stage.id = lead."stageId"
            WHERE lead."agencyId" = $1::uuid`,
          [legacyAgencyId],
        )
      ).rows;
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(legacyLeadIds.open)).toMatchObject({ name: "Novo pedido", state: "OPEN" });
      expect(byId.get(legacyLeadIds.qualified)).toMatchObject({
        name: "Em orçamentação",
        state: "QUALIFIED",
      });
      expect(byId.get(legacyLeadIds.disqualified)).toMatchObject({
        name: "Não quer",
        state: "DISQUALIFIED",
      });
      expect(byId.get(legacyLeadIds.accepted)).toMatchObject({
        name: "Aceite",
        state: "QUALIFIED",
      });
      expect(rows).toHaveLength(4);
    } finally {
      await check.end();
    }
  });
});

describe("lead stage placement and moves", () => {
  const leadId = randomUuid();
  const leadId2 = randomUuid();

  it("places a new lead in the first NOVO stage and records when it entered", async () => {
    await insertLeadAsAdmin(freshAgencyId, leadId);
    expect(await leadStageName(leadId)).toBe("Novo pedido");
    const rows = await adminQuery<{ stageChangedAt: Date | null }>(
      `SELECT "stageChangedAt" FROM sales.lead WHERE id = $1::uuid`,
      [leadId],
    );
    expect(rows[0]?.stageChangedAt).toBeInstanceOf(Date);
  });

  it("moves a lead with a matching lock version and writes one history row per move", async () => {
    const target = await stageIdByName(freshAgencyId, "Em orçamentação");
    const origin = await stageIdByName(freshAgencyId, "Novo pedido");
    const [outcome] = await adminQuery<{ outcome: string }>(
      `SELECT sales.move_lead_stage($1::uuid, $2::uuid, 1, $3::uuid, 'STAFF', 'staff-principal-1', NULL) AS outcome`,
      [freshAgencyId, leadId, target],
    );
    expect(outcome?.outcome).toBe("MOVED");
    expect(await leadStageName(leadId)).toBe("Em orçamentação");
    const lead = await adminQuery<{ lockVersion: string }>(
      `SELECT "lockVersion"::text FROM sales.lead WHERE id = $1::uuid`,
      [leadId],
    );
    expect(lead[0]?.lockVersion).toBe("2");
    const history = await adminQuery<{
      fromStageId: string | null;
      toStageId: string;
      actor: string;
      staffPrincipalId: string | null;
    }>(
      `SELECT "fromStageId", "toStageId", actor, "staffPrincipalId"
         FROM sales.lead_stage_event WHERE "leadId" = $1::uuid`,
      [leadId],
    );
    expect(history).toEqual([
      {
        fromStageId: origin,
        toStageId: target,
        actor: "STAFF",
        staffPrincipalId: "staff-principal-1",
      },
    ]);
  });

  it("returns STALE for an outdated lock version and does not move or write history", async () => {
    const target = await stageIdByName(freshAgencyId, "Proposta enviada");
    const [outcome] = await adminQuery<{ outcome: string }>(
      `SELECT sales.move_lead_stage($1::uuid, $2::uuid, 1, $3::uuid, 'AUTOMATIC', NULL, NULL) AS outcome`,
      [freshAgencyId, leadId, target],
    );
    expect(outcome?.outcome).toBe("STALE");
    expect(await leadStageName(leadId)).toBe("Em orçamentação");
    const count = await adminQuery<{ count: string }>(
      `SELECT count(*)::text AS count FROM sales.lead_stage_event WHERE "leadId" = $1::uuid`,
      [leadId],
    );
    expect(count[0]?.count).toBe("1");
  });

  it("returns NOT_FOUND for an unknown lead and INVALID_STAGE for another Agency's stage", async () => {
    const target = await stageIdByName(freshAgencyId, "Proposta enviada");
    const [missing] = await adminQuery<{ outcome: string }>(
      `SELECT sales.move_lead_stage($1::uuid, $2::uuid, 1, $3::uuid, 'AUTOMATIC', NULL, NULL) AS outcome`,
      [freshAgencyId, randomUuid(), target],
    );
    expect(missing?.outcome).toBe("NOT_FOUND");
    const foreignStage = await stageIdByName(secondAgencyId, "Proposta enviada");
    const [foreign] = await adminQuery<{ outcome: string }>(
      `SELECT sales.move_lead_stage($1::uuid, $2::uuid, 2, $3::uuid, 'AUTOMATIC', NULL, NULL) AS outcome`,
      [freshAgencyId, leadId, foreignStage],
    );
    expect(foreign?.outcome).toBe("INVALID_STAGE");
  });

  it("rejects a direct stage change that bypasses sales.move_lead_stage", async () => {
    const target = await stageIdByName(freshAgencyId, "Proposta enviada");
    await insertLeadAsAdmin(freshAgencyId, leadId2);
    const code = await queryErrorCode(() =>
      admin!.query(
        `UPDATE sales.lead SET "stageId" = $2::uuid, "lockVersion" = "lockVersion" + 1 WHERE id = $1::uuid`,
        [leadId2, target],
      ),
    );
    expect(code).toBe("55000");
    expect(await leadStageName(leadId2)).toBe("Novo pedido");
  });
});

describe("protected stage administration", () => {
  it("archives an unused, non-automation stage and refuses a stage holding leads or an automation target", async () => {
    const holding = await stageIdByName(freshAgencyId, "Novo pedido");
    const automationTarget = await stageIdByName(freshAgencyId, "Concluída");
    const unused = await stageIdByName(freshAgencyId, "Aguarda pagamento e documentos");

    const archive = async (stageId: string): Promise<string> =>
      (
        await adminQuery<{ outcome: string }>(
          `SELECT sales.archive_pipeline_stage($1::uuid, $2::uuid) AS outcome`,
          [freshAgencyId, stageId],
        )
      )[0]!.outcome;

    expect(await archive(holding)).toBe("IN_USE");
    expect(await archive(automationTarget)).toBe("AUTOMATION_TARGET");
    expect(await archive(unused)).toBe("ARCHIVED");
    const rows = await adminQuery<{ archived: boolean }>(
      `SELECT archived FROM sales.pipeline_stage WHERE id = $1::uuid`,
      [unused],
    );
    expect(rows[0]?.archived).toBe(true);
  });

  it("creates and updates a stage with a compare-and-swap, and returns STALE on a stale version", async () => {
    const stageId = randomUuid();
    const upsert = async (expected: number | null, name: string): Promise<string> =>
      (
        await adminQuery<{ outcome: string }>(
          `SELECT sales.upsert_pipeline_stage($1::uuid, $2::uuid, $3::bigint, $4, '#123456', 13, 'EM_TRABALHO') AS outcome`,
          [freshAgencyId, stageId, expected, name],
        )
      )[0]!.outcome;

    expect(await upsert(null, "Etapa de teste")).toBe("CREATED");
    expect(await upsert(1, "Etapa de teste v2")).toBe("UPDATED");
    expect(await upsert(1, "Etapa de teste v3")).toBe("STALE");
  });

  it("sets an automation target and rejects an unknown event", async () => {
    const stage = await stageIdByName(freshAgencyId, "Em viagem");
    const set = async (event: string): Promise<string> =>
      (
        await adminQuery<{ outcome: string }>(
          `SELECT sales.set_pipeline_automation($1::uuid, $2, $3::uuid) AS outcome`,
          [freshAgencyId, event, stage],
        )
      )[0]!.outcome;
    expect(await set("TRIP_STARTED")).toBe("SET");
    expect(await set("NOT_AN_EVENT")).toBe("INVALID_EVENT");
  });
});

describe("pipeline PostgreSQL privileges", () => {
  const tables = [
    "sales.pipeline_stage",
    "sales.pipeline_automation",
    "sales.lost_reason",
    "sales.lead_stage_event",
  ] as const;

  it("gives the Admin runtime SELECT only on the pipeline tables", async () => {
    for (const table of tables) {
      const row = (
        await ownerQuery<Record<string, boolean>>(`
          SELECT has_table_privilege('travelos_admin_api', '${table}', 'SELECT') AS can_select,
                 has_table_privilege('travelos_admin_api', '${table}', 'INSERT') AS can_insert,
                 has_table_privilege('travelos_admin_api', '${table}', 'UPDATE') AS can_update,
                 has_table_privilege('travelos_admin_api', '${table}', 'DELETE') AS can_delete
        `)
      )[0]!;
      expect(row).toEqual({
        can_select: true,
        can_insert: false,
        can_update: false,
        can_delete: false,
      });
    }
  });

  it("gives the worker no access to the pipeline tables", async () => {
    for (const table of tables) {
      const code = await queryErrorCode(() => worker!.query(`SELECT 1 FROM ${table} LIMIT 1`));
      expect(code).toBe("42501");
    }
  });

  it("rejects UPDATE and DELETE on lead stage history by the Admin runtime", async () => {
    const code = await queryErrorCode(() =>
      admin!.query(`UPDATE sales.lead_stage_event SET reason = 'x'`),
    );
    expect(code).toBe("42501");
    const deleteCode = await queryErrorCode(() =>
      admin!.query(`DELETE FROM sales.lead_stage_event`),
    );
    expect(deleteCode).toBe("42501");
  });
});

describe("stage type guard and lost reason administration", () => {
  const outcomeOf = async (call: string, params: unknown[]): Promise<string> =>
    (await adminQuery<{ outcome: string }>(`SELECT ${call} AS outcome`, params))[0]!.outcome;

  it("keeps at least one active stage of every type on upsert and archive", async () => {
    const extra = randomUuid();
    const novo = await stageIdByName(secondAgencyId, "Novo pedido");
    expect(
      await outcomeOf(
        `sales.upsert_pipeline_stage($1::uuid, $2::uuid, NULL, 'Teste novo', '#123456', 13, 'NOVO')`,
        [secondAgencyId, extra],
      ),
    ).toBe("CREATED");

    // Novo pedido is no longer the only NOVO stage, so it may change type.
    const [novoRow] = await adminQuery<{ lockVersion: string }>(
      `SELECT "lockVersion"::text AS "lockVersion" FROM sales.pipeline_stage WHERE id = $1::uuid`,
      [novo],
    );
    expect(
      await outcomeOf(
        `sales.upsert_pipeline_stage($1::uuid, $2::uuid, $3::bigint, 'Novo pedido', '#2563eb', 1, 'EM_TRABALHO')`,
        [secondAgencyId, novo, novoRow!.lockVersion],
      ),
    ).toBe("UPDATED");

    // The extra stage is now the only active NOVO stage: it can neither change type nor be archived.
    expect(
      await outcomeOf(
        `sales.upsert_pipeline_stage($1::uuid, $2::uuid, 1::bigint, 'Teste novo', '#123456', 13, 'EM_TRABALHO')`,
        [secondAgencyId, extra],
      ),
    ).toBe("LAST_OF_TYPE");
    expect(
      await outcomeOf(`sales.archive_pipeline_stage($1::uuid, $2::uuid)`, [secondAgencyId, extra]),
    ).toBe("LAST_OF_TYPE");
    const rows = await adminQuery<{ type: string }>(
      `SELECT type FROM sales.pipeline_stage WHERE id = $1::uuid`,
      [extra],
    );
    expect(rows).toEqual([{ type: "NOVO" }]);
  });

  it("creates, compares and archives lost reasons", async () => {
    const reason = randomUuid();
    expect(
      await outcomeOf(`sales.upsert_lost_reason($1::uuid, $2::uuid, NULL, 'Motivo novo', 6)`, [
        secondAgencyId,
        reason,
      ]),
    ).toBe("CREATED");
    expect(
      await outcomeOf(
        `sales.upsert_lost_reason($1::uuid, $2::uuid, 7::bigint, 'Motivo editado', 6)`,
        [secondAgencyId, reason],
      ),
    ).toBe("STALE");
    expect(
      await outcomeOf(
        `sales.upsert_lost_reason($1::uuid, $2::uuid, 1::bigint, 'Motivo editado', 6)`,
        [secondAgencyId, reason],
      ),
    ).toBe("UPDATED");
    expect(
      await outcomeOf(
        `sales.upsert_lost_reason($1::uuid, $2::uuid, 1::bigint, 'Motivo antigo', 6)`,
        [secondAgencyId, reason],
      ),
    ).toBe("STALE");
    expect(
      await outcomeOf(`sales.archive_lost_reason($1::uuid, $2::uuid)`, [secondAgencyId, reason]),
    ).toBe("ARCHIVED");
    expect(
      await outcomeOf(`sales.archive_lost_reason($1::uuid, $2::uuid)`, [
        secondAgencyId,
        randomUuid(),
      ]),
    ).toBe("NOT_FOUND");
  });

  it("seeds only UUIDv7 identifiers for the default stages and lost reasons", async () => {
    const rows = await adminQuery<{ bad: string }>(
      `SELECT (
         (SELECT count(*) FROM sales.pipeline_stage AS stage
           WHERE stage."agencyId" = $1::uuid AND stage.name = ANY($2::text[])
             AND stage.id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
         + (SELECT count(*) FROM sales.lost_reason AS reason
             WHERE reason."agencyId" = $1::uuid AND reason.label = ANY($3::text[])
               AND reason.id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
       )::text AS bad`,
      [secondAgencyId, DEFAULT_STAGES.map(([name]) => name), DEFAULT_LOST_REASONS],
    );
    expect(rows[0]?.bad).toBe("0");
  });
});
