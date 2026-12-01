import { describe, expect, it } from "vitest";

import type { PipelineApplyOutcome, PipelinePort } from "../../src/index.js";
import {
  importSubmission,
  IntakeFormVersionNotFoundError,
  type ImportRequestRecord,
  type IntakeStore,
  type IntakeSubmission,
} from "../../src/modules/intake/import-request.js";
import type { MatchPerson } from "../../src/modules/intake/matching.js";

const AGENCY_ID = "0194a000-0000-7000-8000-0000000000a1";
const FORM_ID = "0194a000-0000-7000-8000-0000000000f1";
const CUSTOMER_ID = "0194a000-0000-7000-8000-0000000000c1";
/** Lead ids are UUIDv7 like every TravelOS identifier. */
const leadIdFor = (sequence: number): string =>
  `0194a000-0000-7000-8000-${String(sequence).padStart(12, "0")}`;
const LEAD_1 = leadIdFor(1);

const definition = {
  formId: FORM_ID,
  slug: "pedido-viagem",
  version: 1,
  title: "Pedido de viagem",
  thankYou: "Obrigado!",
  consentText: "Autorizo o tratamento dos meus dados.",
  style: { primary: "#0f766e", font: "system", radius: 8 },
  fields: [
    { key: "name", label: "Nome completo", type: "text", required: true },
    { key: "email", label: "Email", type: "text", required: false },
    { key: "phone", label: "Telefone", type: "text", required: false },
    { key: "consent", label: "Consentimento", type: "boolean", required: true },
    { key: "destino", label: "Destino", type: "text", required: true, role: "DESTINATION" },
    {
      key: "datas",
      label: "Datas da viagem",
      type: "daterange",
      required: false,
      role: "TRAVEL_DATES",
    },
    { key: "adultos", label: "Adultos", type: "number", required: true, role: "ADULTS" },
    { key: "criancas", label: "Crianças", type: "number", required: false, role: "CHILDREN" },
    {
      key: "orcamento",
      label: "Orçamento indicativo (€)",
      type: "number",
      required: false,
      role: "BUDGET",
    },
    { key: "origem", label: "Origem ou partida", type: "text", required: false, role: "ORIGIN" },
  ],
};

const person = (overrides: Partial<MatchPerson>): MatchPerson => ({
  customerId: CUSTOMER_ID,
  personId: "0194a000-0000-7000-8000-0000000000e1",
  surname: "Silva",
  email: null,
  phone: null,
  isPrimaryContact: true,
  customerCreatedAt: "2026-01-10T10:00:00.000Z",
  ...overrides,
});

const submission = (
  answers: Record<string, unknown>,
  remoteId = "site-submission-0001",
): IntakeSubmission => ({
  remoteId,
  formId: FORM_ID,
  version: 1,
  answers,
  submittedAt: "2026-11-30T09:00:00.000Z",
});

const validAnswers = {
  name: "Ana Silva",
  email: "Ana.Silva@Example.com",
  consent: true,
  destino: "Açores",
  datas: { start: "2027-05-01", end: "2027-05-10" },
  adultos: 2,
  criancas: 1,
  orcamento: 2500,
  origem: "Lisboa",
};

interface Harness {
  readonly store: IntakeStore;
  readonly imported: ImportRequestRecord[];
  readonly lookups: { email: string | null; phone: string | null }[];
  readonly events: string[];
  readonly pipeline: PipelinePort;
}

const harness = (people: readonly MatchPerson[] = []): Harness => {
  const imported: ImportRequestRecord[] = [];
  const lookups: { email: string | null; phone: string | null }[] = [];
  const events: string[] = [];
  const leadIds = new Map<string, string>();
  const store: IntakeStore = {
    async readFormVersion(formId, version) {
      return formId === FORM_ID && version === 1 ? { agencyId: AGENCY_ID, definition } : null;
    },
    async findCandidates(agencyId, email, phone) {
      expect(agencyId).toBe(AGENCY_ID);
      lookups.push({ email, phone });
      return people;
    },
    async importRequest(record) {
      const existing = leadIds.get(record.remoteId);
      if (existing !== undefined) return { leadId: existing, created: false };
      const leadId = leadIdFor(leadIds.size + 1);
      leadIds.set(record.remoteId, leadId);
      imported.push(record);
      return { leadId, created: true };
    },
  };
  const outcome: PipelineApplyOutcome = { moved: true, reason: "FORWARD", toStageId: "stage" };
  const pipeline = {
    applyEvent: async (leadId: string, event: string, actor: string) => {
      events.push(`${leadId}:${event}:${actor}`);
      return outcome;
    },
  } as unknown as PipelinePort;
  return { store, imported, lookups, events, pipeline };
};

const run = (h: Harness, input: IntakeSubmission) =>
  importSubmission({ store: h.store, pipelineFor: () => h.pipeline }, input);

describe("importSubmission customer matching", () => {
  it("exact email and surname links the request to the existing customer and creates only a lead", async () => {
    const h = harness([person({ email: "ana.silva@example.com" })]);
    const result = await run(h, submission(validAnswers));
    expect(result).toEqual({ leadId: LEAD_1, created: true });
    expect(h.imported[0]).toMatchObject({
      linkCustomerId: CUSTOMER_ID,
      duplicateCustomerIds: [],
      tags: [],
      email: "ana.silva@example.com",
    });
  });

  it("shared email different surname creates a new customer marked POSSIBLE_DUPLICATE", async () => {
    const h = harness([person({ email: "ana.silva@example.com", surname: "Costa" })]);
    await run(h, submission(validAnswers));
    expect(h.imported[0]).toMatchObject({
      linkCustomerId: null,
      duplicateCustomerIds: [CUSTOMER_ID],
      tags: ["POSSIBLE_DUPLICATE"],
      displayName: "Ana Silva",
      givenName: "Ana",
      familyName: "Silva",
    });
  });

  it("phone 912 345 678 is the same as +351912345678", async () => {
    const h = harness([person({ phone: "+351912345678", surname: "Silva" })]);
    await run(h, submission({ ...validAnswers, email: undefined, phone: "912 345 678" }));
    expect(h.lookups).toEqual([{ email: null, phone: "+351912345678" }]);
    expect(h.imported[0]).toMatchObject({ phone: "+351912345678", linkCustomerId: CUSTOMER_ID });
  });

  it("a request whose person is not a primary contact is not linked", async () => {
    const h = harness([person({ email: "ana.silva@example.com", isPrimaryContact: false })]);
    await run(h, submission(validAnswers));
    expect(h.imported[0]).toMatchObject({
      linkCustomerId: null,
      duplicateCustomerIds: [CUSTOMER_ID],
    });
  });
});

describe("importSubmission validation and mapping", () => {
  it("invalid answers still create the lead, tagged REVIEW, and keep every answer", async () => {
    const h = harness();
    const result = await run(h, submission({ ...validAnswers, adultos: "muitos" }));
    expect(result.created).toBe(true);
    expect(h.imported[0]?.tags).toEqual(["REVIEW"]);
    expect(h.imported[0]?.adultCount).toBeNull();
    const questions = (
      h.imported[0]?.formAnswers as { questions: { key: string; value: unknown }[] }
    ).questions;
    expect(questions.find((question) => question.key === "adultos")?.value).toBe("muitos");
    expect(questions.map((question) => question.key)).toEqual(
      expect.arrayContaining([
        "name",
        "email",
        "destino",
        "datas",
        "criancas",
        "orcamento",
        "origem",
      ]),
    );
  });

  it("a request with neither email nor phone is REVIEW and never searches for a customer", async () => {
    const h = harness();
    const { email: _email, ...withoutEmail } = validAnswers;
    await run(h, submission(withoutEmail));
    expect(h.lookups).toEqual([]);
    expect(h.imported[0]).toMatchObject({ tags: ["REVIEW"], linkCustomerId: null });
  });

  it("maps destination, dates, adults, children, budget in euros and origin to lead fields", async () => {
    const h = harness();
    await run(h, submission(validAnswers));
    expect(h.imported[0]).toMatchObject({
      destination: "Açores",
      travelStartDate: "2027-05-01",
      travelEndDate: "2027-05-10",
      adultCount: 2,
      childCount: 1,
      budgetMinor: 250_000n,
      budgetCurrency: "EUR",
      originText: "Lisboa",
      tags: [],
    });
  });

  it("records the request in formAnswers with the form title and the published labels", async () => {
    const h = harness();
    await run(h, submission(validAnswers));
    expect(h.imported[0]?.formAnswers).toMatchObject({
      formId: FORM_ID,
      formTitle: "Pedido de viagem",
      version: 1,
      submittedAt: "2026-11-30T09:00:00.000Z",
    });
    const questions = (h.imported[0]?.formAnswers as { questions: { label: string }[] }).questions;
    expect(questions.find((question) => question.label === "Adultos")).toBeDefined();
  });

  it("applies REQUEST_IMPORTED once, when the lead is created", async () => {
    const h = harness();
    await run(h, submission(validAnswers));
    expect(h.events).toEqual([`${LEAD_1}:REQUEST_IMPORTED:AUTOMATIC`]);
  });

  it("an unknown form version is an error and writes nothing", async () => {
    const h = harness();
    await expect(
      importSubmission(
        { store: h.store, pipelineFor: () => h.pipeline },
        { ...submission(validAnswers), version: 9 },
      ),
    ).rejects.toBeInstanceOf(IntakeFormVersionNotFoundError);
    expect(h.imported).toEqual([]);
  });
});

describe("importSubmission idempotency", () => {
  it("reimport is idempotent: the same remote id returns the existing lead and applies nothing again", async () => {
    const h = harness();
    const first = await run(h, submission(validAnswers));
    const second = await run(h, submission(validAnswers));
    expect(first).toEqual({ leadId: LEAD_1, created: true });
    expect(second).toEqual({ leadId: LEAD_1, created: false });
    expect(h.imported).toHaveLength(1);
    expect(h.events).toEqual([`${LEAD_1}:REQUEST_IMPORTED:AUTOMATIC`]);
  });
});
