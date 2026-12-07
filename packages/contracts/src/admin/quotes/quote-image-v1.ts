import { z } from "zod";

import { AdminLockVersionSchema } from "../lock-version.js";
import { AdminOpaqueIdSchema } from "../money.js";

/** Pictures of a quote. REFERENCE is internal (never leaves the agency); PROPOSAL may go into the proposal. */
export const AdminQuoteImagePurposeSchema = z.enum(["REFERENCE", "PROPOSAL"]);

/** Credits of an imported free picture (Wikimedia Commons); null for every other picture. */
export const AdminQuoteImageAttributionV1Schema = z
  .object({
    author: z.string().max(200).nullable(),
    licence: z.string().min(1).max(80),
    licenceUrl: z.string().max(1000).startsWith("https://").nullable(),
    sourceUrl: z.string().max(1000).startsWith("https://").nullable(),
  })
  .strict();

export const AdminQuoteImageV1Schema = z
  .object({
    id: AdminOpaqueIdSchema,
    quoteId: AdminOpaqueIdSchema,
    mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
    sizeBytes: z
      .number()
      .int()
      .min(1)
      .max(10 * 1024 * 1024),
    width: z.number().int().min(1).nullable(),
    height: z.number().int().min(1).nullable(),
    purpose: AdminQuoteImagePurposeSchema,
    lineId: AdminOpaqueIdSchema.nullable(),
    isCover: z.boolean(),
    caption: z.string().max(200).nullable(),
    position: z.number().int().min(0),
    attribution: AdminQuoteImageAttributionV1Schema.nullable(),
    lockVersion: AdminLockVersionSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const AdminQuoteImageListV1ResponseSchema = z
  .object({ images: z.array(AdminQuoteImageV1Schema).max(60) })
  .strict();

/** PATCH: absent fields keep their stored value; expectedLockVersion guards the picture. */
export const AdminQuoteImagePatchV1RequestSchema = z
  .object({
    expectedLockVersion: AdminLockVersionSchema,
    purpose: AdminQuoteImagePurposeSchema.optional(),
    lineId: AdminOpaqueIdSchema.nullable().optional(),
    isCover: z.boolean().optional(),
    caption: z.string().trim().max(200).nullable().optional(),
    position: z.number().int().min(0).max(59).optional(),
  })
  .strict();

/** DELETE query: optional compare-and-set on the picture's lock version. */
export const AdminQuoteImageDeleteQuerySchema = z
  .object({ expectedLockVersion: AdminLockVersionSchema })
  .strict();

export type AdminQuoteImageV1 = z.infer<typeof AdminQuoteImageV1Schema>;
export type AdminQuoteImagePatchV1Request = z.input<typeof AdminQuoteImagePatchV1RequestSchema>;
