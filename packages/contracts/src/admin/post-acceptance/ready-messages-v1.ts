import { z } from "zod";

/** A ready-to-send message: the agent copies the text or opens the mailto or WhatsApp link. */
export const AdminReadyMessageV1ResponseSchema = z
  .object({
    text: z.string(),
    mailtoUrl: z.string(),
    whatsappUrl: z.string(),
  })
  .strict();

export type AdminReadyMessageV1Response = z.infer<typeof AdminReadyMessageV1ResponseSchema>;
