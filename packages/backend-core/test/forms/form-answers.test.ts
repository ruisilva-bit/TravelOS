import { describe, expect, it } from "vitest";

import {
  validateAnswers,
  type FormAnswerDefinition,
} from "../../src/modules/forms/domain/form-answers.js";

// The same fields as the default request form (form-definition-v1.ts in @travelos/contracts). Kept here
// so this package does not import the contracts package.
const DEFAULT_FIELDS: FormAnswerDefinition["fields"] = [
  { key: "name", type: "text", required: true },
  { key: "email", type: "text", required: false },
  { key: "phone", type: "text", required: false },
  { key: "consent", type: "boolean", required: true },
  { key: "destino", type: "text", required: true, role: "DESTINATION" },
  { key: "datas", type: "daterange", required: false, role: "TRAVEL_DATES" },
  { key: "adultos", type: "number", required: true, role: "ADULTS" },
  { key: "criancas", type: "number", required: false, role: "CHILDREN" },
  { key: "orcamento", type: "number", required: false, role: "BUDGET" },
  { key: "origem", type: "text", required: false, role: "ORIGIN" },
];

describe("validateAnswers", () => {
  const definition = { fields: DEFAULT_FIELDS };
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

describe("validateAnswers count and budget limits", () => {
  const definition = { fields: DEFAULT_FIELDS };
  const valid = {
    name: "Ana Silva",
    email: "ana.silva@example.com",
    destino: "Açores",
    adultos: 2,
    consent: true,
  };

  it("accepts any non-negative safe integer as a budget in whole euros", () => {
    expect(validateAnswers(definition, { ...valid, orcamento: 0 })).toMatchObject({
      ok: true,
      normalized: { orcamento: 0 },
    });
    expect(validateAnswers(definition, { ...valid, orcamento: 1_000_000_001 })).toMatchObject({
      ok: true,
      normalized: { orcamento: 1_000_000_001 },
    });
    expect(
      validateAnswers(definition, { ...valid, orcamento: Number.MAX_SAFE_INTEGER }),
    ).toMatchObject({ ok: true, normalized: { orcamento: Number.MAX_SAFE_INTEGER } });
    expect(validateAnswers(definition, { ...valid, orcamento: "123456789012" })).toMatchObject({
      ok: true,
      normalized: { orcamento: 123456789012 },
    });
  });

  it("rejects a budget that is not a safe integer or is negative", () => {
    expect(
      validateAnswers(definition, { ...valid, orcamento: Number.MAX_SAFE_INTEGER + 2 }),
    ).toMatchObject({
      ok: false,
      issues: [{ key: "orcamento", code: "invalid_number" }],
    });
    expect(validateAnswers(definition, { ...valid, orcamento: -5 })).toMatchObject({
      ok: false,
      issues: [{ key: "orcamento", code: "invalid_number" }],
    });
  });

  it("keeps the 1,000,000 ceiling for adults and children", () => {
    expect(validateAnswers(definition, { ...valid, adultos: 1_000_000 }).ok).toBe(true);
    expect(validateAnswers(definition, { ...valid, adultos: 1_000_001 })).toMatchObject({
      ok: false,
      issues: [{ key: "adultos", code: "invalid_number" }],
    });
    expect(validateAnswers(definition, { ...valid, criancas: 1_000_001 })).toMatchObject({
      ok: false,
      issues: [{ key: "criancas", code: "invalid_number" }],
    });
  });
});
