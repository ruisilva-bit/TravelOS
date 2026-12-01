import { z } from "zod";

import { FormDefinitionV1Schema, FormDraftV1Schema } from "../../forms/form-definition-v1.js";
import { AdminLockVersionSchema } from "../lock-version.js";
import { AdminOpaqueIdSchema } from "../money.js";

const SLUG = z
  .string()
  .regex(/^[a-z0-9-]{3,40}$/u, "Expected 3 to 40 lowercase letters, digits or hyphens");

/** Creates a form with the default draft. The slug is fixed after creation: it names the widget. */
export const AdminRequestFormCreateV1RequestSchema = z
  .object({
    slug: SLUG,
    title: z.string().trim().min(1).max(120),
  })
  .strict();

export const AdminRequestFormDraftUpdateV1RequestSchema = z
  .object({
    expectedLockVersion: AdminLockVersionSchema,
    draft: FormDraftV1Schema,
  })
  .strict();

/** Publish and unpublish both need the lock version the staff member last saw. */
export const AdminRequestFormLockV1RequestSchema = z
  .object({ expectedLockVersion: AdminLockVersionSchema })
  .strict();

export const AdminRequestFormIdV1ResponseSchema = z
  .object({ formId: AdminOpaqueIdSchema })
  .strict();

export const AdminRequestFormSummaryV1Schema = z
  .object({
    formId: AdminOpaqueIdSchema,
    slug: z.string(),
    title: z.string(),
    isAccepting: z.boolean(),
    latestVersion: z.number().int().min(0),
    lockVersion: AdminLockVersionSchema,
    updatedAt: z.iso.datetime(),
  })
  .strict();

export const AdminRequestFormsV1ResponseSchema = z
  .object({ forms: z.array(AdminRequestFormSummaryV1Schema) })
  .strict();

/** One form with its draft and its latest published version (null before the first publish). */
export const AdminRequestFormV1ResponseSchema = z
  .object({
    formId: AdminOpaqueIdSchema,
    slug: z.string(),
    isAccepting: z.boolean(),
    latestVersion: z.number().int().min(0),
    lockVersion: AdminLockVersionSchema,
    draft: FormDraftV1Schema,
    publishedVersion: z
      .object({
        version: z.number().int().min(1),
        publishedAt: z.iso.datetime(),
        definition: FormDefinitionV1Schema,
      })
      .strict()
      .nullable(),
  })
  .strict();

export type AdminRequestFormV1Response = z.infer<typeof AdminRequestFormV1ResponseSchema>;
export type AdminRequestFormSummaryV1 = z.infer<typeof AdminRequestFormSummaryV1Schema>;
export type AdminRequestFormCreateV1Request = z.infer<typeof AdminRequestFormCreateV1RequestSchema>;
export type AdminRequestFormDraftUpdateV1Request = z.infer<
  typeof AdminRequestFormDraftUpdateV1RequestSchema
>;
export type AdminRequestFormLockV1Request = z.infer<typeof AdminRequestFormLockV1RequestSchema>;
export type AdminRequestFormsV1Response = z.infer<typeof AdminRequestFormsV1ResponseSchema>;
