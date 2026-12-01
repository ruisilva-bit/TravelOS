import { z } from "zod";

/** Read-only state of the website sync: counts and error kinds only, never content. */
export const AdminGatewayStatusV1ResponseSchema = z
  .object({
    enabled: z.boolean(),
    lastSuccessAt: z.string().nullable(),
    lastError: z.enum(["REMOTE_UNAVAILABLE", "REMOTE_REJECTED", "LOCAL_UNAVAILABLE"]).optional(),
    pendingPush: z.number().int().min(0),
    deadLetters: z.number().int().min(0),
    oldestDeadLetterAgeSeconds: z.number().int().min(0).nullable(),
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
