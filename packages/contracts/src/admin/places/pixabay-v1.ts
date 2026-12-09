import { z } from "zod";

// Pixabay photos for staff. The browser gets ids and the credits; the pictures come through our own thumbnail
// route and are downloaded by the server on import (Pixabay forbids hotlinking). No upstream address is exposed.

const PIXABAY_ID = z.number().int().min(1).max(1_000_000_000_000);

export const AdminPixabaySearchV1QuerySchema = z
  .object({ q: z.string().trim().min(3).max(120) })
  .strict();

export const AdminPixabayThumbV1QuerySchema = z
  .object({ id: z.coerce.number().pipe(PIXABAY_ID) })
  .strict();

export const AdminPixabayPhotoV1Schema = z
  .object({
    id: PIXABAY_ID,
    author: z.string().max(200).nullable(),
    pageUrl: z.string().max(1000).startsWith("https://pixabay.com/"),
    tags: z.string().max(200),
    width: z.number().int().min(1),
    height: z.number().int().min(1),
  })
  .strict();

export const AdminPixabaySearchV1ResponseSchema = z
  .object({ photos: z.array(AdminPixabayPhotoV1Schema).max(24) })
  .strict();

export const AdminPixabayImportV1RequestSchema = z.object({ pixabayId: PIXABAY_ID }).strict();

export type AdminPixabayPhotoV1 = z.infer<typeof AdminPixabayPhotoV1Schema>;
export type AdminPixabaySearchV1Response = z.infer<typeof AdminPixabaySearchV1ResponseSchema>;
