import { z } from "zod";

import { AdminOpaqueIdSchema } from "../admin/money.js";

/**
 * Configurable request form (Pedido de viagem). A draft is edited in place; publishing copies it into
 * an immutable version. The fixed fields name, email, phone and consent are always present.
 * validateAnswers (backend-core, modules/forms/domain/form-answers.ts) is the answer-side counterpart of these rules.
 */
export const FORM_FIELD_TYPES = [
  "text",
  "longtext",
  "number",
  "date",
  "daterange",
  "select",
  "multiselect",
  "boolean",
  "country",
] as const;

export const FORM_FIELD_ROLES = [
  "DESTINATION",
  "TRAVEL_DATES",
  "ADULTS",
  "CHILDREN",
  "BUDGET",
  "ORIGIN",
] as const;

export const FORM_FONTS = ["system", "serif", "rounded"] as const;

export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];
export type FormFieldRole = (typeof FORM_FIELD_ROLES)[number];

/** Which field types each role may use. Each role appears at most once per form. */
export const FORM_ROLE_FIELD_TYPES: Readonly<Record<FormFieldRole, readonly FormFieldType[]>> = {
  DESTINATION: ["text", "select", "country"],
  TRAVEL_DATES: ["daterange"],
  ADULTS: ["number"],
  CHILDREN: ["number"],
  BUDGET: ["number"],
  ORIGIN: ["text", "select", "country"],
};

/** Fixed fields: the key and the type and required flag are fixed; the label and help are editable. */
const FIXED_FIELDS: Readonly<Record<string, { type: FormFieldType; required: boolean }>> = {
  name: { type: "text", required: true },
  email: { type: "text", required: false },
  phone: { type: "text", required: false },
  consent: { type: "boolean", required: true },
};

/** The four fields every form has. Their key, type and required flag cannot change. */
export const FORM_FIXED_FIELD_KEYS = Object.keys(FIXED_FIELDS) as readonly string[];

const FIELD_KEY = /^[a-z][a-z0-9_]{1,40}$/u;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/u;
const SLUG = /^[a-z0-9-]{3,40}$/u;

const FieldSchema = z
  .object({
    key: z.string().regex(FIELD_KEY, "Expected a lowercase key of 2 to 41 characters"),
    label: z.string().trim().min(1).max(120),
    help: z.string().trim().min(1).max(300).optional(),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean(),
    options: z.array(z.string().trim().min(1).max(120)).min(1).max(30).optional(),
    role: z.enum(FORM_FIELD_ROLES).optional(),
  })
  .strict();

const DraftShape = {
  title: z.string().trim().min(1).max(120),
  intro: z.string().trim().min(1).max(1000).optional(),
  thankYou: z.string().trim().min(1).max(1000),
  consentText: z.string().trim().min(1).max(1000),
  style: z
    .object({
      primary: z.string().regex(HEX_COLOR, "Expected a #rrggbb colour"),
      font: z.enum(FORM_FONTS),
      radius: z.number().int().min(0).max(24),
    })
    .strict(),
  fields: z.array(FieldSchema).min(4).max(60),
};

type DraftFields = z.infer<typeof FieldSchema>[];

/** Field-level rules that a plain object shape cannot express. Reported as issues on fields. */
const checkFields = (fields: DraftFields, ctx: z.RefinementCtx): void => {
  const seenKeys = new Set<string>();
  const seenRoles = new Set<FormFieldRole>();
  fields.forEach((field, index) => {
    if (seenKeys.has(field.key)) {
      ctx.addIssue({
        code: "custom",
        path: ["fields", index, "key"],
        message: "Duplicate field key",
      });
    }
    seenKeys.add(field.key);

    const fixed = FIXED_FIELDS[field.key];
    if (fixed !== undefined) {
      if (
        field.type !== fixed.type ||
        field.required !== fixed.required ||
        field.role !== undefined
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index],
          message: `Fixed field ${field.key} must keep its type and required flag and carry no role`,
        });
      }
    }

    if (field.role !== undefined) {
      if (seenRoles.has(field.role)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "role"],
          message: "Role used twice",
        });
      }
      seenRoles.add(field.role);
      if (!FORM_ROLE_FIELD_TYPES[field.role].includes(field.type)) {
        ctx.addIssue({
          code: "custom",
          path: ["fields", index, "type"],
          message: `Role ${field.role} does not fit type ${field.type}`,
        });
      }
    }

    const isChoice = field.type === "select" || field.type === "multiselect";
    if (isChoice && field.options === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["fields", index, "options"],
        message: "Choice fields need options",
      });
    }
    if (!isChoice && field.options !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["fields", index, "options"],
        message: "Only choice fields have options",
      });
    }
    if (field.options !== undefined && new Set(field.options).size !== field.options.length) {
      ctx.addIssue({
        code: "custom",
        path: ["fields", index, "options"],
        message: "Options must be unique",
      });
    }
  });

  for (const key of Object.keys(FIXED_FIELDS)) {
    if (!seenKeys.has(key)) {
      ctx.addIssue({ code: "custom", path: ["fields"], message: `Missing fixed field ${key}` });
    }
  }
};

/** The editable part of a form. The server keeps formId, slug and version outside the draft. */
export const FormDraftV1Schema = z
  .object(DraftShape)
  .strict()
  .superRefine((draft, ctx) => {
    checkFields(draft.fields, ctx);
  });

/** A published definition: the draft plus its identity and version. Versions are immutable. */
export const FormDefinitionV1Schema = z
  .object({
    formId: AdminOpaqueIdSchema,
    slug: z.string().regex(SLUG, "Expected 3 to 40 lowercase letters, digits or hyphens"),
    version: z.number().int().min(1),
    ...DraftShape,
  })
  .strict()
  .superRefine((definition, ctx) => {
    checkFields(definition.fields, ctx);
  });

export type FormDraftV1 = z.infer<typeof FormDraftV1Schema>;
export type FormDefinitionV1 = z.infer<typeof FormDefinitionV1Schema>;
export type FormFieldV1 = z.infer<typeof FieldSchema>;

/** The starting draft for a new form: the fixed fields and the standard travel-request questions. */
export const defaultRequestFormDraft = (title: string): FormDraftV1 => ({
  title,
  thankYou: "Obrigado! Recebemos o seu pedido e entraremos em contacto em breve.",
  consentText:
    "Autorizo a agência a tratar os meus dados para preparar esta proposta, de acordo com a política de privacidade.",
  style: { primary: "#0f766e", font: "system", radius: 8 },
  fields: [
    { key: "name", label: "Nome completo", type: "text", required: true },
    {
      key: "email",
      label: "Email",
      help: "Indique pelo menos o email ou o telefone.",
      type: "text",
      required: false,
    },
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
});
