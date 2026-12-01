import { z } from "zod";

/** Read-only state of the website sync: counts and error kinds only, never content. */
export const AdminGatewayStatusV1ResponseSchema = z
  .object({
    enabled: z.boolean(),
    lastSuccessAt: z.string().nullable(),
    lastError: z.enum(["REMOTE_UNAVAILABLE", "LOCAL_UNAVAILABLE"]).optional(),
    pendingPush: z.number().int().min(0),
    deadLetters: z.number().int().min(0),
  })
  .strict();

export type AdminGatewayStatusV1Response = z.infer<typeof AdminGatewayStatusV1ResponseSchema>;
