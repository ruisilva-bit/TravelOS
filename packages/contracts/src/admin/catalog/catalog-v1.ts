import { z } from "zod";

import { AdminLockVersionSchema } from "../lock-version.js";
import { AdminOpaqueIdSchema } from "../money.js";
import { AdminQuoteCategorySchema, AdminQuoteMinorUnitsSchema } from "../quotes/quote-v1.js";

// Agency service catalog. Supplier names and NET / recommended / PVP prices are INTERNAL_ONLY staff data.

const IATA = z.string().regex(/^[A-Z]{3}$/u);
const TIME_TEXT = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const HTTPS_URL = z.string().max(1000).startsWith("https://");
const text = (maximum: number) => z.string().trim().min(1).max(maximum);
const nullableText = (maximum: number) => z.string().trim().max(maximum).nullable();

/** Flight and accommodation details, with the same field names as a quote line. */
export const AdminCatalogDetailsV1Schema = z
  .object({
    fromIata: IATA.nullable().optional(),
    toIata: IATA.nullable().optional(),
    departTime: TIME_TEXT.nullable().optional(),
    arriveTime: TIME_TEXT.nullable().optional(),
    carrier: nullableText(80).optional(),
    flightNumber: nullableText(12).optional(),
    baggage: nullableText(120).optional(),
    roomType: nullableText(120).optional(),
    boardBasis: nullableText(80).optional(),
    location: nullableText(200).optional(),
  })
  .strict();

const catalogItemShape = {
  category: AdminQuoteCategorySchema,
  service: text(200),
  supplierName: nullableText(200).optional(),
  description: nullableText(2000).optional(),
  netSupplierMinor: AdminQuoteMinorUnitsSchema.nullable().optional(),
  recommendedMinor: AdminQuoteMinorUnitsSchema.nullable().optional(),
  pvpMinor: AdminQuoteMinorUnitsSchema.nullable().optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/u)
    .optional(),
  details: AdminCatalogDetailsV1Schema.nullable().optional(),
  imageUrl: HTTPS_URL.nullable().optional(),
} as const;

export const AdminCatalogCreateV1RequestSchema = z.object(catalogItemShape).strict();

export const AdminCatalogUpdateV1RequestSchema = z
  .object({ expectedLockVersion: AdminLockVersionSchema, ...catalogItemShape })
  .strict();

export const AdminCatalogArchiveV1RequestSchema = z
  .object({ expectedLockVersion: AdminLockVersionSchema })
  .strict();

export const AdminCatalogListV1QuerySchema = z
  .object({
    q: z.string().trim().max(100).optional(),
    category: AdminQuoteCategorySchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const AdminCatalogSuppliersV1QuerySchema = z
  .object({ q: z.string().trim().max(100).optional() })
  .strict();

export const AdminCatalogItemV1ResponseSchema = z.object({
  id: AdminOpaqueIdSchema,
  category: AdminQuoteCategorySchema,
  service: z.string(),
  supplierName: z.string().nullable(),
  description: z.string().nullable(),
  netSupplierMinor: AdminQuoteMinorUnitsSchema.nullable(),
  recommendedMinor: AdminQuoteMinorUnitsSchema.nullable(),
  pvpMinor: AdminQuoteMinorUnitsSchema.nullable(),
  currency: z.string(),
  details: AdminCatalogDetailsV1Schema.nullable(),
  imageUrl: z.string().nullable(),
  archived: z.boolean(),
  useCount: z.number().int().min(0),
  lastUsedAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
  lockVersion: AdminLockVersionSchema,
  /** The first picture (for the list thumbnail) and how many pictures the item has. */
  firstImageId: AdminOpaqueIdSchema.nullable(),
  imageCount: z.number().int().min(0).max(12),
});

export const AdminCatalogListV1ResponseSchema = z.object({
  items: z.array(AdminCatalogItemV1ResponseSchema),
});

export const AdminCatalogSuppliersV1ResponseSchema = z.object({
  items: z.array(z.string().min(1).max(200)).max(20),
});

export type AdminCatalogCreateV1Request = z.input<typeof AdminCatalogCreateV1RequestSchema>;
export type AdminCatalogUpdateV1Request = z.input<typeof AdminCatalogUpdateV1RequestSchema>;
export type AdminCatalogItemV1Response = z.infer<typeof AdminCatalogItemV1ResponseSchema>;
export type AdminCatalogListV1Response = z.infer<typeof AdminCatalogListV1ResponseSchema>;
