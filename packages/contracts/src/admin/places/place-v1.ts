import { z } from "zod";

// Hotel and place lookups for staff (OpenStreetMap, Wikimedia Commons). Read-only; nothing here is stored
// except when a staff member creates a catalog item or imports a picture from the picker.

const HTTPS_URL = z.string().max(1000).startsWith("https://");
const COMMONS_FILE_TITLE = z.string().trim().min(6).max(240).startsWith("File:");

export const AdminPlaceKindSchema = z.enum(["hotel", "place"]);

export const AdminPlaceSearchV1QuerySchema = z
  .object({
    q: z.string().trim().min(3).max(120),
    kind: AdminPlaceKindSchema.default("place"),
  })
  .strict();

export const AdminPlaceV1Schema = z
  .object({
    osmId: z.string().regex(/^(?:node|way|relation)\/\d{1,19}$/u),
    name: z.string().min(1).max(200),
    category: z.string().max(120),
    stars: z.number().int().min(1).max(7).nullable(),
    address: z.string().max(300).nullable(),
    city: z.string().max(120).nullable(),
    country: z
      .string()
      .regex(/^[A-Z]{2}$/u)
      .nullable(),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    website: HTTPS_URL.nullable(),
    mapUrl: HTTPS_URL,
  })
  .strict();

export const AdminPlaceSearchV1ResponseSchema = z
  .object({ places: z.array(AdminPlaceV1Schema).max(8) })
  .strict();

export const AdminPlaceDetailsV1QuerySchema = z
  .object({ osmId: z.string().regex(/^(?:node|way|relation)\/\d{1,19}$/u) })
  .strict();

/** Stars and website of one place (from OpenStreetMap), each null when unknown. */
export const AdminPlaceDetailsV1ResponseSchema = z
  .object({ stars: z.number().int().min(1).max(7).nullable(), website: HTTPS_URL.nullable() })
  .strict();

export const AdminPlacePhotoSearchV1QuerySchema = z
  .object({ q: z.string().trim().min(3).max(120) })
  .strict();

export const AdminPlacePhotoThumbV1QuerySchema = z
  .object({ fileTitle: COMMONS_FILE_TITLE })
  .strict();

export const AdminPlacePhotoV1Schema = z
  .object({
    fileTitle: COMMONS_FILE_TITLE,
    thumbUrl: HTTPS_URL,
    fullUrl: HTTPS_URL,
    width: z.number().int().min(1),
    height: z.number().int().min(1),
    mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
    author: z.string().max(200).nullable(),
    licence: z.string().min(1).max(80),
    licenceUrl: HTTPS_URL.nullable(),
    sourceUrl: HTTPS_URL.nullable(),
  })
  .strict();

export const AdminPlacePhotoSearchV1ResponseSchema = z
  .object({ photos: z.array(AdminPlacePhotoV1Schema).max(12) })
  .strict();

export const AdminCommonsImportV1RequestSchema = z
  .object({ fileTitle: COMMONS_FILE_TITLE })
  .strict();

export const AdminCatalogFromPlaceV1RequestSchema = z
  .object({
    osmId: z.string().regex(/^(?:node|way|relation)\/\d{1,19}$/u),
    name: z.string().trim().min(1).max(200),
    category: z.literal("ACCOMMODATION"),
    city: z.string().trim().max(120).nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    stars: z.number().int().min(1).max(7).nullable().optional(),
    website: HTTPS_URL.nullable().optional(),
    mapUrl: HTTPS_URL.nullable().optional(),
  })
  .strict();

export type AdminPlaceV1 = z.infer<typeof AdminPlaceV1Schema>;
export type AdminPlaceDetailsV1Response = z.infer<typeof AdminPlaceDetailsV1ResponseSchema>;
export type AdminPlacePhotoV1 = z.infer<typeof AdminPlacePhotoV1Schema>;
export type AdminPlaceSearchV1Response = z.infer<typeof AdminPlaceSearchV1ResponseSchema>;
export type AdminPlacePhotoSearchV1Response = z.infer<typeof AdminPlacePhotoSearchV1ResponseSchema>;
export type AdminCatalogFromPlaceV1Request = z.input<typeof AdminCatalogFromPlaceV1RequestSchema>;
