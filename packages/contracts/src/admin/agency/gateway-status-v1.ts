import { z } from "zod";

/** Read-only state of the website sync: counts and error kinds only, never content. */
export const AdminGatewayStatusV1ResponseSchema = z
  .object({
    enabled: z.boolean(),
    /** The website's public origin while the sync is on, for the embed snippet of a request form. */
    publicBaseUrl: z.string().max(200).optional(),
    lastSuccessAt: z.string().nullable(),
    lastError: z
      .enum([
        "REMOTE_UNAVAILABLE",
        "REMOTE_REJECTED",
        "LOCAL_UNAVAILABLE",
        // The document key cannot be read: customer uploads wait on the website until it can.
        "DOCUMENT_KEY_MISSING",
      ])
      .optional(),
    /** Short class of the last unreachable failure, to debug the first setup (no driver text). */
    lastErrorDetail: z
      .string()
      .regex(/^[A-Z_]{3,30}$/u)
      .optional(),
    pendingPush: z.number().int().min(0),
    deadLetters: z.number().int().min(0),
    oldestDeadLetterAgeSeconds: z.number().int().min(0).nullable(),
    /** Customer uploads still waiting on the website. The website purges them after 30 days. */
    pendingUploads: z.number().int().min(0),
    /** Age of the oldest waiting upload in seconds, or null. Warn well before 30 days (2592000 s). */
    oldestUploadAgeSeconds: z.number().int().min(0).nullable(),
  })
  .strict();

export type AdminGatewayStatusV1Response = z.infer<typeof AdminGatewayStatusV1ResponseSchema>;

/** What "retry the dead letters" put back to work. */
export const AdminGatewayRetryV1ResponseSchema = z
  .object({
    pushes: z.number().int().min(0),
    pulls: z.number().int().min(0),
    conversions: z.number().int().min(0),
  })
  .strict();

export type AdminGatewayRetryV1Response = z.infer<typeof AdminGatewayRetryV1ResponseSchema>;
