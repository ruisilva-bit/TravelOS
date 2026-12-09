import { z } from "zod";

import { AdminLockVersionSchema } from "../lock-version.js";
import { AdminOpaqueIdSchema } from "../money.js";
import { AdminQuoteImageAttributionV1Schema } from "../quotes/quote-image-v1.js";

/** Pictures of a catalog item (at most 12). They are copied into a quote when the item is used there. */
export const AdminCatalogImageV1Schema = z
  .object({
    id: AdminOpaqueIdSchema,
    catalogItemId: AdminOpaqueIdSchema,
    mime: z.enum(["image/png", "image/jpeg", "image/webp"]),
    sizeBytes: z
      .number()
      .int()
      .min(1)
      .max(10 * 1024 * 1024),
    width: z.number().int().min(1).nullable(),
    height: z.number().int().min(1).nullable(),
    caption: z.string().max(200).nullable(),
    position: z.number().int().min(0),
    attribution: AdminQuoteImageAttributionV1Schema.nullable(),
    lockVersion: AdminLockVersionSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const AdminCatalogImageListV1ResponseSchema = z
  .object({ images: z.array(AdminCatalogImageV1Schema).max(12) })
  .strict();

/** PATCH: absent fields keep their stored value; expectedLockVersion guards the picture. */
export const AdminCatalogImagePatchV1RequestSchema = z
  .object({
    expectedLockVersion: AdminLockVersionSchema,
    caption: z.string().trim().max(200).nullable().optional(),
    position: z.number().int().min(0).max(11).optional(),
  })
  .strict();

/** DELETE query: optional compare-and-set on the picture's lock version. */
export const AdminCatalogImageDeleteQuerySchema = z
  .object({ expectedLockVersion: AdminLockVersionSchema })
  .strict();

/** A catalog item was picked into an existing quote line: copy its pictures onto the quote. */
export const AdminQuoteLineCatalogImagesV1RequestSchema = z
  .object({ catalogItemId: AdminOpaqueIdSchema })
  .strict();

/** What the quote answers after the pictures of a catalog item were copied onto it. */
export const AdminCatalogImagesCopiedV1ResponseSchema = z
  .object({
    imagesAdded: z.number().int().min(0).max(12),
    imagesSkipped: z.number().int().min(0).max(12),
    imagesUnavailable: z.boolean(),
  })
  .strict();

export type AdminCatalogImageV1 = z.infer<typeof AdminCatalogImageV1Schema>;
export type AdminCatalogImagePatchV1Request = z.input<typeof AdminCatalogImagePatchV1RequestSchema>;
