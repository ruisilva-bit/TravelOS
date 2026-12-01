import { describe, expect, it } from "vitest";

import {
  defaultRequestFormDraft,
  FormDefinitionV1Schema,
  FormDraftV1Schema,
} from "../src/forms/form-definition-v1.js";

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
