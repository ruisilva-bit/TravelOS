import { z } from "zod";

import { AdminOpaqueIdSchema } from "../money.js";
import { AdminReadyMessageV1ResponseSchema } from "./ready-messages-v1.js";

/** Metadata of a stored document. The bytes are only available through a download. */
export const AdminDocumentMetaV1Schema = z
  .object({
    id: AdminOpaqueIdSchema,
    filename: z.string(),
    mime: z.string(),
    sizeBytes: z.number().int().min(1),
    uploadedAt: z.string(),
  })
  .strict();

/** One traveller of a Lead with the sensitive fields. Needs traveller.view_sensitive. */
export const AdminTravellerV1Schema = z
  .object({
    index: z.number().int().min(0),
    personId: AdminOpaqueIdSchema,
    givenName: z.string(),
    familyName: z.string(),
    birthDate: z.string().nullable(),
    nationality: z.string().nullable(),
    documentType: z.string().nullable(),
    documentNumber: z.string().nullable(),
    documentExpiry: z.string().nullable(),
    complete: z.boolean(),
    documents: z.array(AdminDocumentMetaV1Schema),
  })
  .strict();

export const AdminLeadTravellersV1ResponseSchema = z
  .object({
    expected: z.number().int().min(1),
    complete: z.boolean(),
    /** Times the customer sent data that could not be accepted, since data was last accepted. */
    rejectedSubmissions: z.number().int().min(0).default(0),
    travellers: z.array(AdminTravellerV1Schema),
  })
  .strict();

export const AdminTripDocumentsV1ResponseSchema = z
  .object({
    documents: z.array(AdminDocumentMetaV1Schema),
    /** Links to the published page that are neither revoked nor expired. */
    activeLinks: z.number().int().min(0),
    published: z.boolean(),
  })
  .strict();

export const AdminTripDocsPublishV1ResponseSchema = z
  .object({
    url: z.string(),
    expiresAt: z.string(),
    message: AdminReadyMessageV1ResponseSchema.nullable(),
  })
  .strict();

export const AdminTripDocsUnpublishV1ResponseSchema = z
  .object({ revoked: z.number().int().min(0) })
  .strict();

/** Upload query: the body is the raw file (Content-Type is its type, at most 10 MB). */
export const AdminTripDocumentUploadV1QuerySchema = z
  .object({ filename: z.string().min(1).max(255) })
  .strict();

export type AdminDocumentMetaV1 = z.infer<typeof AdminDocumentMetaV1Schema>;
export type AdminLeadTravellersV1Response = z.infer<typeof AdminLeadTravellersV1ResponseSchema>;
export type AdminTripDocumentsV1Response = z.infer<typeof AdminTripDocumentsV1ResponseSchema>;
export type AdminTripDocsUnpublishV1Response = z.infer<
  typeof AdminTripDocsUnpublishV1ResponseSchema
>;
export type AdminTripDocsPublishV1Response = z.infer<typeof AdminTripDocsPublishV1ResponseSchema>;
