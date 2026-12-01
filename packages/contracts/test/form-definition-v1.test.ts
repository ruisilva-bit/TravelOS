import { describe, expect, it } from "vitest";

import {
  defaultRequestFormDraft,
  FormDefinitionV1Schema,
  FormDraftV1Schema,
} from "../src/forms/form-definition-v1.js";
import { validateAnswers, type FormAnswerDefinition } from "../src/forms/form-answers.js";

const FORM_ID = "00000000-0000-7000-8000-000000000010";

const fullDefinition = (overrides: Record<string, unknown> = {}) => ({
  formId: FORM_ID,
  slug: "pedido-viagem",
  version: 1,
  ...defaultRequestFormDraft("Pedido de viagem"),
  ...overrides,
});

const withFields = (fields: unknown[]) => ({ ...defaultRequestFormDraft("Pedido"), fields });

const fieldsOf = (
  overrides: Record<string, Record<string, unknown>> = {},
): Record<string, unknown>[] =>
  defaultRequestFormDraft("Pedido").fields.map((field) => ({
    ...field,
    ...(overrides[field.key] ?? {}),
  }));

describe("form definition v1 contract", () => {
  it("accepts the default form as a draft and as a published definition", () => {
    expect(FormDraftV1Schema.safeParse(defaultRequestFormDraft("Pedido de viagem")).success).toBe(
      true,
    );
    expect(FormDefinitionV1Schema.safeParse(fullDefinition()).success).toBe(true);
  });

  it("keeps the fixed fields name, email, phone and consent with their fixed types", () => {
    const keys = defaultRequestFormDraft("Pedido").fields.map((field) => field.key);
    expect(keys).toEqual(expect.arrayContaining(["name", "email", "phone", "consent"]));
  });

  it("rejects an invalid slug and an unknown top-level key", () => {
    expect(FormDefinitionV1Schema.safeParse(fullDefinition({ slug: "ab" })).success).toBe(false);
    expect(FormDefinitionV1Schema.safeParse(fullDefinition({ slug: "Pedido" })).success).toBe(
      false,
    );
    expect(FormDraftV1Schema.safeParse({ ...defaultRequestFormDraft("P"), extra: 1 }).success).toBe(
      false,
    );
  });

  it("rejects an invalid field key", () => {
    const fields = fieldsOf();
    fields.push({ ...fields[0], key: "Bad-Key" });
    expect(FormDraftV1Schema.safeParse(withFields(fields)).success).toBe(false);
  });

  it("rejects duplicate field keys", () => {
    const fields = fieldsOf();
    fields.push({ ...fields[0] });
    expect(FormDraftV1Schema.safeParse(withFields(fields)).success).toBe(false);
  });

  it("rejects a missing fixed field and a retyped fixed field", () => {
    const withoutPhone = fieldsOf().filter((field) => field.key !== "phone");
    expect(FormDraftV1Schema.safeParse(withFields(withoutPhone)).success).toBe(false);
    const retypedEmail = fieldsOf({ email: { type: "number" } });
    expect(FormDraftV1Schema.safeParse(withFields(retypedEmail)).success).toBe(false);
  });

  it("rejects a fixed name or consent field that is not required", () => {
    expect(
      FormDraftV1Schema.safeParse(withFields(fieldsOf({ name: { required: false } }))).success,
    ).toBe(false);
    expect(
      FormDraftV1Schema.safeParse(withFields(fieldsOf({ consent: { required: false } }))).success,
    ).toBe(false);
  });

  it("rejects a role on the wrong field type (ADULTS must be a number)", () => {
    const fields = fieldsOf({ adultos: { type: "text" } });
    expect(FormDraftV1Schema.safeParse(withFields(fields)).success).toBe(false);
  });

  it("rejects the same role on two fields", () => {
    const fields = fieldsOf({ criancas: { role: "ADULTS" } });
    expect(FormDraftV1Schema.safeParse(withFields(fields)).success).toBe(false);
  });

  it("requires options on select fields and forbids them on other types", () => {
    const fields = fieldsOf({ origem: { type: "select" } });
    expect(FormDraftV1Schema.safeParse(withFields(fields)).success).toBe(false);
    const withOptions = fieldsOf({ origem: { type: "select", options: ["Lisboa", "Porto"] } });
    expect(FormDraftV1Schema.safeParse(withFields(withOptions)).success).toBe(true);
    const textWithOptions = fieldsOf({ origem: { options: ["Lisboa"] } });
    expect(FormDraftV1Schema.safeParse(withFields(textWithOptions)).success).toBe(false);
  });

  it("rejects a non-hex primary colour and a radius above 24", () => {
    const base = defaultRequestFormDraft("Pedido");
    expect(
      FormDraftV1Schema.safeParse({ ...base, style: { ...base.style, primary: "teal" } }).success,
    ).toBe(false);
    expect(
      FormDraftV1Schema.safeParse({ ...base, style: { ...base.style, radius: 25 } }).success,
    ).toBe(false);
  });
});

describe("validateAnswers", () => {
  const definition = { fields: defaultRequestFormDraft("Pedido").fields };
  const valid = {
    name: "  Ana Silva ",
    email: "Ana.Silva@Example.TEST",
    destino: "Açores",
    datas: { start: "2027-05-01", end: "2027-05-10" },
    adultos: "2",
    criancas: 1,
    orcamento: 2500,
    consent: true,
  };

  const issuesOf = (answers: Record<string, unknown>) => {
    const result = validateAnswers(definition, answers);
    if (result.ok) throw new Error("expected issues");
    return result.issues;
  };

  it("normalizes a valid submission: trims, lowercases email, parses counts", () => {
    const result = validateAnswers(definition, valid);
    expect(result).toEqual({
      ok: true,
      normalized: {
        name: "Ana Silva",
        email: "ana.silva@example.test",
        destino: "Açores",
        datas: { start: "2027-05-01", end: "2027-05-10" },
        adultos: 2,
        criancas: 1,
        orcamento: 2500,
        consent: true,
      },
    });
  });

  it("keeps the phone as typed (trimmed) and accepts a phone without an email", () => {
    const result = validateAnswers(definition, {
      ...valid,
      email: undefined,
      phone: "  +351 912 345 678 ",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.normalized["phone"]).toBe("+351 912 345 678");
  });

  it("requires a name, consent and an email or a phone", () => {
    expect(issuesOf({ ...valid, name: "   " })).toContainEqual({ key: "name", code: "required" });
    expect(issuesOf({ ...valid, consent: false })).toContainEqual({
      key: "consent",
      code: "consent_required",
    });
    expect(issuesOf({ ...valid, email: "" })).toContainEqual({
      key: "email",
      code: "contact_required",
    });
  });

  it("rejects a malformed email and phone", () => {
    expect(issuesOf({ ...valid, email: "ana@" })).toContainEqual({
      key: "email",
      code: "invalid_email",
    });
    expect(issuesOf({ ...valid, phone: "abc" })).toContainEqual({
      key: "phone",
      code: "invalid_phone",
    });
  });

  it("rejects a date range whose start is after its end, and a non-date", () => {
    expect(
      issuesOf({ ...valid, datas: { start: "2027-05-10", end: "2027-05-01" } }),
    ).toContainEqual({ key: "datas", code: "invalid_daterange" });
    expect(
      issuesOf({ ...valid, datas: { start: "2027-02-30", end: "2027-03-01" } }),
    ).toContainEqual({ key: "datas", code: "invalid_daterange" });
  });

  it("enforces number bounds: non-negative integers only", () => {
    expect(issuesOf({ ...valid, adultos: -1 })).toContainEqual({
      key: "adultos",
      code: "invalid_number",
    });
    expect(issuesOf({ ...valid, orcamento: 1.5 })).toContainEqual({
      key: "orcamento",
      code: "invalid_number",
    });
    expect(issuesOf({ ...valid, criancas: "abc" })).toContainEqual({
      key: "criancas",
      code: "invalid_number",
    });
  });

  it("enforces the text length limits: text 300, longtext 3000", () => {
    expect(issuesOf({ ...valid, destino: "a".repeat(301) })).toContainEqual({
      key: "destino",
      code: "too_long",
    });
    const longtext: FormAnswerDefinition = {
      fields: [{ key: "notas", type: "longtext", required: false }],
    };
    expect(validateAnswers(longtext, { notas: "a".repeat(3000) }).ok).toBe(true);
    expect(validateAnswers(longtext, { notas: "a".repeat(3001) }).ok).toBe(false);
  });

  it("rejects an option that is not offered and deduplicates multi-select answers", () => {
    const choice: FormAnswerDefinition = {
      fields: [
        { key: "interesses", type: "multiselect", required: true, options: ["Praia", "Cidade"] },
        { key: "clima", type: "select", required: false, options: ["Quente", "Frio"] },
      ],
    };
    expect(validateAnswers(choice, { interesses: ["Praia", "Praia"] })).toEqual({
      ok: true,
      normalized: { interesses: ["Praia"] },
    });
    expect(validateAnswers(choice, { interesses: ["Praia"], clima: "Tropical" })).toEqual({
      ok: false,
      issues: [{ key: "clima", code: "invalid_option" }],
    });
  });

  it("normalizes a country to uppercase ISO alpha-2 and rejects other shapes", () => {
    const country: FormAnswerDefinition = {
      fields: [{ key: "pais", type: "country", required: true }],
    };
    expect(validateAnswers(country, { pais: " pt " })).toEqual({
      ok: true,
      normalized: { pais: "PT" },
    });
    expect(validateAnswers(country, { pais: "Portugal" }).ok).toBe(false);
  });

  it("reports a missing required answer and drops unknown keys without an error", () => {
    const { destino: _destino, ...withoutDestino } = valid;
    expect(issuesOf({ ...withoutDestino, extra: "x" })).toEqual([
      { key: "destino", code: "required" },
    ]);
    const result = validateAnswers(definition, { ...valid, extra: "x" });
    expect(result.ok && "extra" in result.normalized).toBe(false);
  });
});
