import { z } from "zod";

/** A ready-to-send message: the agent copies the text or opens the mailto or WhatsApp link. */
export const AdminReadyMessageV1ResponseSchema = z
  .object({
    text: z.string(),
    mailtoUrl: z.string(),
    whatsappUrl: z.string(),
  })
  .strict();

/**
 * Optional customer link to the traveller-data form. The raw share token is shown only once when the quote
 * is sent, so the agent passes the link back here; it is echoed into the text and never stored.
 */
export const AdminAcceptanceMessageV1QuerySchema = z
  .object({
    travellerDataUrl: z.string().min(1).max(500).optional(),
  })
  .strict();

export type AdminReadyMessageV1Response = z.infer<typeof AdminReadyMessageV1ResponseSchema>;
