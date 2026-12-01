import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  IntakeFormVersionNotFoundError,
  asOpaqueId,
  createStaffRequestFormOperations,
  type StaffRequestFormOperations,
} from "../../packages/backend-core/src/index.js";
import {
  createPostgresIntakeImport,
  createPostgresPersistence,
  createPostgresRequestFormRepository,
  createStaffAccessRepository,
  createUuidV7,
  type IntakeImport,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import {
  defaultRequestFormDraft,
  FormDraftV1Schema,
} from "../../packages/contracts/src/forms/form-definition-v1.js";
import type { Client } from "pg";
import {
  clientFor,
  createOwnerClient,
  host,
  port,
  registrySessionResolver,
  createStaff,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  setupTripFixtures,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const DATABASE = "travelos_intake";

let owner: Client;
let operations: StaffRequestFormOperations;
let managerCookie: string;
let workerPersistence: PostgresPersistence<Record<string, never>>;
let intake: IntakeImport;
let formId: string;

const FORM_SLUG = "pedido-viagem";
const SUBMITTED_AT = "2026-11-30T09:00:00.000Z";
const ANA_CUSTOMER = createUuidV7();
const BRUNO_CUSTOMER = createUuidV7();

/** A customer with its primary contact, written as the owner (the same rows staff qualification creates). */
const seedCustomer = async (
  customerId: string,
  givenName: string,
  familyName: string,
  email: string | null,
  phone: string | null,
) => {
  const personId = createUuidV7();
  await owner.query(
    `INSERT INTO crm.person (id, "agencyId", "givenName", "familyName", email, phone)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [personId, agencyId, givenName, familyName, email, phone],
  );
  await owner.query(
    `INSERT INTO crm.customer (id, "agencyId", "displayName") VALUES ($1, $2, $3)`,
    [customerId, agencyId, `${givenName} ${familyName}`],
  );
  await owner.query(
    `INSERT INTO crm.customer_person ("agencyId", "customerId", "personId", role, "isPrimary")
     VALUES ($1, $2, $3, 'PRIMARY_CONTACT', true)`,
    [agencyId, customerId, personId],
  );
};

const leadByRemoteId = async (remoteId: string) =>
  (
    await owner.query(
      `SELECT lead.id::text AS id, lead."customerId"::text AS "customerId", lead.source,
              lead."intakeChannel", lead.tags, lead.destination, lead."originText",
              lead."travelStartDate"::text AS "travelStartDate", lead."travelEndDate"::text AS "travelEndDate",
              lead."adultCount", lead."childCount", lead."indicativeBudgetMinor"::text AS "budgetMinor",
              lead."indicativeBudgetCurrency", lead."contactGivenName", lead."contactFamilyName",
              lead."contactPhone", lead."formAnswers", stage.name AS "stageName", lead.state
         FROM sales.lead AS lead
         JOIN sales.pipeline_stage AS stage ON stage.id = lead."stageId" AND stage."agencyId" = lead."agencyId"
        WHERE lead."remoteSubmissionId" = $1`,
      [remoteId],
    )
  ).rows;

const anaAnswers = {
  name: "Ana Silva",
  email: "Ana.Silva@synthetic.test",
  consent: true,
  destino: "Açores",
  datas: { start: "2027-05-01", end: "2027-05-10" },
  adultos: 2,
  criancas: 1,
  orcamento: 2500,
  origem: "Lisboa",
};

beforeAll(async () => {
  await setupTripFixtures(DATABASE);
  const adminPersistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
  owner = await createOwnerClient(databaseName);
  managerCookie = (
    await createStaff(owner, sessions, "intake-manager", ["agency.manage_settings"], {
      agencyId: agencyId as string,
    })
  ).cookie;
  operations = createStaffRequestFormOperations({
    repository: createPostgresRequestFormRepository(adminPersistence),
    authorizationRepository: createStaffAccessRepository(adminPersistence),
    sessionResolver,
    isPublishableDraft: (draft) => FormDraftV1Schema.safeParse(draft).success,
  });

  // The published form the website submissions name: created and published through the admin operations.
  formId = createUuidV7();
  const created = await operations.createForm(managerCookie, {
    formId: asOpaqueId(formId),
    slug: FORM_SLUG,
    draft: defaultRequestFormDraft("Pedido de viagem"),
  });
  expect(created).toBe(asOpaqueId(formId));
  const detail = await operations.getForm(managerCookie, asOpaqueId(formId));
  await operations.publish(managerCookie, asOpaqueId(formId), {
    expectedLockVersion: detail.lockVersion,
  });

  await seedCustomer(ANA_CUSTOMER, "Ana", "Silva", "ana.silva@synthetic.test", null);
  await seedCustomer(BRUNO_CUSTOMER, "Bruno", "Costa", null, "912 345 678");

  workerPersistence = createPostgresPersistence({
    host,
    port,
    database: databaseName,
    user: "travelos_worker",
    tls: { mode: "DISABLED_LOOPBACK_ONLY" },
    applicationName: "intake-test",
    maxConnections: 3,
  });
  intake = createPostgresIntakeImport(workerPersistence);
});

afterAll(async () => {
  await workerPersistence?.destroy();
  await owner?.end();
  await teardownTripFixtures();
});

const submission = (remoteId: string, answers: Record<string, unknown>, version = 1) => ({
  remoteId,
  formId,
  version,
  answers,
  submittedAt: SUBMITTED_AT,
});

describe.sequential("website request import as the worker (0009)", () => {
  it("links an exact email and surname to the existing customer, maps the roles and fires REQUEST_IMPORTED", async () => {
    const result = await intake.importSubmission(submission("site-ana-1", anaAnswers));
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-ana-1");
    expect(lead).toMatchObject({
      id: result.leadId,
      customerId: ANA_CUSTOMER,
      source: "WEBSITE",
      intakeChannel: "WEBSITE",
      tags: [],
      state: "OPEN",
      stageName: "Novo pedido",
      destination: "Açores",
      originText: "Lisboa",
      travelStartDate: "2027-05-01",
      travelEndDate: "2027-05-10",
      adultCount: 2,
      childCount: 1,
      budgetMinor: "250000",
      indicativeBudgetCurrency: "EUR",
      contactGivenName: "Ana",
      contactFamilyName: "Silva",
    });
    expect(lead?.formAnswers).toMatchObject({ formTitle: "Pedido de viagem", version: 1 });
  });

  it("reimport is idempotent: the same submission returns the same lead and creates nothing", async () => {
    const first = await leadByRemoteId("site-ana-1");
    const again = await intake.importSubmission(submission("site-ana-1", anaAnswers));
    expect(again).toEqual({ leadId: first[0]?.id, created: false });
    expect(await leadByRemoteId("site-ana-1")).toHaveLength(1);
  });

  it("matches a phone that is written differently, 912 345 678 against the stored phone", async () => {
    const result = await intake.importSubmission(
      submission("site-bruno-1", {
        name: "Bruno Costa",
        consent: true,
        destino: "Madeira",
        adultos: 1,
        phone: "912 345 678",
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-bruno-1");
    expect(lead).toMatchObject({
      customerId: BRUNO_CUSTOMER,
      contactPhone: "+351912345678",
      tags: [],
    });
  });

  it("a shared email with a different surname creates a new customer and records the duplicate candidate", async () => {
    await intake.importSubmission(
      submission("site-familia-1", {
        name: "Rita Costa",
        email: "ana.silva@synthetic.test",
        consent: true,
        destino: "Porto",
        adultos: 1,
      }),
    );
    const [lead] = await leadByRemoteId("site-familia-1");
    expect(lead?.customerId).not.toBe(ANA_CUSTOMER);
    expect(lead?.tags).toEqual(["POSSIBLE_DUPLICATE"]);
    const candidates = await owner.query(
      `SELECT "customerId"::text AS "customerId", "candidateCustomerId"::text AS "candidateCustomerId"
         FROM crm.customer_duplicate_candidate WHERE "customerId" = $1`,
      [lead?.customerId],
    );
    expect(candidates.rows).toEqual([
      { customerId: lead?.customerId, candidateCustomerId: ANA_CUSTOMER },
    ]);
  });

  it("invalid answers still create the lead, tagged REVIEW, and keep the typed answer", async () => {
    const result = await intake.importSubmission(
      submission("site-review-1", {
        name: "Carla Dias",
        email: "carla.dias@synthetic.test",
        consent: true,
        destino: "Algarve",
        adultos: "muitos",
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-review-1");
    expect(lead).toMatchObject({ tags: ["REVIEW"], adultCount: null, destination: "Algarve" });
    const questions = (lead?.formAnswers as { questions: { key: string; value: unknown }[] })
      .questions;
    expect(questions.find((question) => question.key === "adultos")?.value).toBe("muitos");
  });

  it("an unknown form version is refused and writes nothing", async () => {
    const error = await intake.importSubmission(submission("site-missing-1", anaAnswers, 9)).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(IntakeFormVersionNotFoundError);
    expect(await leadByRemoteId("site-missing-1")).toEqual([]);
  });

  it("the worker role has no table privilege on the sales or crm tables", async () => {
    const worker = await clientFor("travelos_worker", databaseName);
    try {
      await expect(worker.query("SELECT count(*) FROM sales.lead")).rejects.toMatchObject({
        code: "42501",
      });
      await expect(worker.query("SELECT count(*) FROM crm.customer")).rejects.toMatchObject({
        code: "42501",
      });
    } finally {
      await worker.end();
    }
  });
});

describe.sequential("website request import hardening (Task 6 fixes)", () => {
  const DUARTE_CUSTOMER = createUuidV7();

  it("a NUL byte in an answer never loses the request: it is imported, NUL stripped, tagged REVIEW", async () => {
    const result = await intake.importSubmission(
      submission("site-nul-1", {
        name: "Dara Nul",
        email: "dara.nul@synthetic.test",
        consent: true,
        destino: "A\u0000çores",
        origem: "Lis\u0000boa",
        adultos: 1,
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-nul-1");
    expect(lead).toMatchObject({ tags: ["REVIEW"], destination: "Açores", originText: "Lisboa" });
    const questions = (lead?.formAnswers as { questions: { key: string; value: unknown }[] })
      .questions;
    expect(questions.find((question) => question.key === "destino")?.value).toBe("Açores");
  });

  it("an over-long name is imported: stored raw answers are capped at 3000 characters and the lead names are clipped", async () => {
    const result = await intake.importSubmission(
      submission("site-long-1", {
        name: `Dara ${"x".repeat(4_000)}`,
        email: "dara.longa@synthetic.test",
        consent: true,
        destino: "Porto",
        adultos: 1,
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-long-1");
    expect(lead?.tags).toEqual(["REVIEW"]);
    expect(lead?.contactGivenName).toBe("Dara");
    expect(lead?.contactFamilyName).toHaveLength(200);
    const questions = (lead?.formAnswers as { questions: { key: string; value: unknown }[] })
      .questions;
    const name = questions.find((question) => question.key === "name")?.value;
    expect(typeof name).toBe("string");
    expect((name as string).length).toBeLessThanOrEqual(3_000);
  });

  it("matches a stored email that has stray spaces and capitals against the normalized request email", async () => {
    await seedCustomer(DUARTE_CUSTOMER, "Duarte", "Lima", "  Duarte.Lima@synthetic.test  ", null);
    const result = await intake.importSubmission(
      submission("site-duarte-1", {
        name: "Duarte Lima",
        email: "duarte.lima@synthetic.test",
        consent: true,
        destino: "Madeira",
        adultos: 1,
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-duarte-1");
    expect(lead).toMatchObject({ customerId: DUARTE_CUSTOMER, tags: [] });
  });

  it("the worker role has no privilege on the duplicate candidate table", async () => {
    const worker = await clientFor("travelos_worker", databaseName);
    try {
      await expect(
        worker.query("SELECT count(*) FROM crm.customer_duplicate_candidate"),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        worker.query(`DELETE FROM crm.customer_duplicate_candidate`),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await worker.end();
    }
  });

  it("a merged Customer is never a match candidate: a request with its email creates a new Customer", async () => {
    const archivedId = createUuidV7();
    await seedCustomer(archivedId, "Eva", "Antiga", "eva.antiga@synthetic.test", null);
    await owner.query(
      `UPDATE crm.customer SET "mergedIntoCustomerId" = $1, "mergedAt" = now() WHERE id = $2`,
      [ANA_CUSTOMER, archivedId],
    );
    const result = await intake.importSubmission(
      submission("site-eva-1", {
        name: "Eva Antiga",
        email: "eva.antiga@synthetic.test",
        consent: true,
        destino: "Sintra",
        adultos: 1,
      }),
    );
    expect(result.created).toBe(true);
    const [lead] = await leadByRemoteId("site-eva-1");
    expect(lead?.customerId).not.toBe(archivedId);
    expect(lead?.tags).toEqual([]);
  });

  it("the worker role cannot execute the customer merge or the duplicate dismissal", async () => {
    const worker = await clientFor("travelos_worker", databaseName);
    try {
      await expect(
        worker.query(`SELECT crm.merge_customers($1::uuid, $2::uuid, $3::uuid, NULL, NULL)`, [
          ANA_CUSTOMER,
          BRUNO_CUSTOMER,
          agencyId,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        worker.query(`SELECT crm.dismiss_duplicate($1::uuid, $2::uuid, $3::uuid)`, [
          agencyId,
          ANA_CUSTOMER,
          BRUNO_CUSTOMER,
        ]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await worker.end();
    }
  });
});
