import { z } from "zod";

import { AdminLockVersionSchema } from "../lock-version.js";
import { AdminOpaqueIdSchema } from "../money.js";
import { AdminQuoteMinorUnitsSchema } from "../quotes/quote-v1.js";

/** Stage and automation vocabulary, mirrored from the pipeline engine. */
export const AdminPipelineStageTypeSchema = z.enum([
  "NOVO",
  "EM_TRABALHO",
  "A_ESPERA_CLIENTE",
  "GANHO",
  "PERDIDO",
  "EM_OPERACAO",
  "CONCLUIDO",
]);

export const AdminPipelineEventSchema = z.enum([
  "REQUEST_IMPORTED",
  "QUOTE_CREATED",
  "QUOTE_SENT",
  "CUSTOMER_REQUESTED_CHANGES",
  "CUSTOMER_ACCEPTED",
  "QUOTE_EXPIRED",
  "MARKED_LOST",
  "READY_FOR_BOOKING",
  "RESERVATIONS_CONFIRMED",
  "TRIP_DOCS_PUBLISHED",
  "TRIP_STARTED",
  "TRIP_ENDED",
]);

export type AdminPipelineEvent = z.infer<typeof AdminPipelineEventSchema>;
export type AdminPipelineStageType = z.infer<typeof AdminPipelineStageTypeSchema>;

const ISO_DATE = z.iso.date();
const HEX_COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/u, "Expected a #rrggbb colour");
const STAGE_POSITION = z.number().int().min(1).max(1_000);
const TEXT_TAG = z.string().trim().min(1).max(60);

/** GET /api/admin/pipeline/board filters. Both are optional and exact-text, never patterns. */
export const AdminPipelineBoardV1QuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    tag: TEXT_TAG.optional(),
  })
  .strict();

export const AdminPipelineCardV1Schema = z
  .object({
    leadId: AdminOpaqueIdSchema,
    customerName: z.string(),
    destination: z.string().nullable(),
    startDate: ISO_DATE.nullable(),
    endDate: ISO_DATE.nullable(),
    valueMinor: AdminQuoteMinorUnitsSchema.nullable(),
    valueCurrencyCode: z.string().length(3).nullable(),
    daysInStage: z.number().int().min(0),
    tags: z.array(z.string()),
    lockVersion: AdminLockVersionSchema,
  })
  .strict();

export const AdminPipelineBoardStageV1Schema = z
  .object({
    id: AdminOpaqueIdSchema,
    name: z.string(),
    color: HEX_COLOR,
    type: AdminPipelineStageTypeSchema,
    position: z.number().int(),
    archived: z.boolean(),
    cards: z.array(AdminPipelineCardV1Schema),
  })
  .strict();

export const AdminPipelineBoardV1ResponseSchema = z
  .object({ stages: z.array(AdminPipelineBoardStageV1Schema) })
  .strict();

export const AdminPipelineStageV1ResponseSchema = z
  .object({
    id: AdminOpaqueIdSchema,
    name: z.string(),
    color: HEX_COLOR,
    position: z.number().int(),
    type: AdminPipelineStageTypeSchema,
    archived: z.boolean(),
    lockVersion: AdminLockVersionSchema,
  })
  .strict();

export const AdminPipelineStagesV1ResponseSchema = z
  .object({ stages: z.array(AdminPipelineStageV1ResponseSchema) })
  .strict();

/**
 * Creates a stage (stageId and expectedLockVersion both null: the server assigns the id) or updates one
 * (both set). Mixing the two is refused, so a stale client cannot silently create a duplicate.
 */
export const AdminPipelineStageUpsertV1RequestSchema = z
  .object({
    stageId: AdminOpaqueIdSchema.nullable(),
    expectedLockVersion: AdminLockVersionSchema.nullable(),
    name: z.string().trim().min(1).max(60),
    color: HEX_COLOR,
    position: STAGE_POSITION,
    type: AdminPipelineStageTypeSchema,
  })
  .strict()
  .refine((value) => (value.stageId === null) === (value.expectedLockVersion === null), {
    message: "A new stage has neither id nor lock version; an existing one has both",
    path: ["expectedLockVersion"],
  });

export const AdminPipelineAutomationV1Schema = z
  .object({ event: AdminPipelineEventSchema, stageId: AdminOpaqueIdSchema.nullable() })
  .strict();

export const AdminPipelineAutomationsV1ResponseSchema = z
  .object({ automations: z.array(AdminPipelineAutomationV1Schema) })
  .strict();

export const AdminPipelineAutomationSetV1RequestSchema = z
  .object({ stageId: AdminOpaqueIdSchema.nullable() })
  .strict();

export const AdminPipelineMoveV1RequestSchema = z
  .object({
    toStageId: AdminOpaqueIdSchema,
    expectedLockVersion: AdminLockVersionSchema,
  })
  .strict();

/** Marking lost needs the Lead's lock version too: the reason and the stage change are one write. */
export const AdminPipelineLostV1RequestSchema = z
  .object({
    lostReasonId: AdminOpaqueIdSchema,
    expectedLockVersion: AdminLockVersionSchema,
    note: z.string().trim().min(1).max(500).nullish(),
  })
  .strict();

export const AdminPipelineLostReasonV1ResponseSchema = z
  .object({
    id: AdminOpaqueIdSchema,
    label: z.string(),
    position: z.number().int(),
    archived: z.boolean(),
    lockVersion: AdminLockVersionSchema,
  })
  .strict();

export const AdminPipelineLostReasonsV1ResponseSchema = z
  .object({ reasons: z.array(AdminPipelineLostReasonV1ResponseSchema) })
  .strict();

/** Same create-or-update rule as stages: both id and lock version null for a new reason. */
export const AdminPipelineLostReasonUpsertV1RequestSchema = z
  .object({
    reasonId: AdminOpaqueIdSchema.nullable(),
    expectedLockVersion: AdminLockVersionSchema.nullable(),
    label: z.string().trim().min(1).max(80),
    position: STAGE_POSITION,
  })
  .strict()
  .refine((value) => (value.reasonId === null) === (value.expectedLockVersion === null), {
    message: "A new lost reason has neither id nor lock version; an existing one has both",
    path: ["expectedLockVersion"],
  });

/** Command responses: a plain acknowledgement, or the id of a row the server just created or updated. */
export const AdminPipelineOkV1ResponseSchema = z.object({ ok: z.literal(true) }).strict();
export const AdminPipelineIdV1ResponseSchema = z.object({ id: AdminOpaqueIdSchema }).strict();

export type AdminPipelineBoardV1Query = z.infer<typeof AdminPipelineBoardV1QuerySchema>;
export type AdminPipelineBoardV1Response = z.infer<typeof AdminPipelineBoardV1ResponseSchema>;
export type AdminPipelineStagesV1Response = z.infer<typeof AdminPipelineStagesV1ResponseSchema>;
export type AdminPipelineStageUpsertV1Request = z.input<
  typeof AdminPipelineStageUpsertV1RequestSchema
>;
export type AdminPipelineAutomationsV1Response = z.infer<
  typeof AdminPipelineAutomationsV1ResponseSchema
>;
export type AdminPipelineMoveV1Request = z.input<typeof AdminPipelineMoveV1RequestSchema>;
export type AdminPipelineLostV1Request = z.input<typeof AdminPipelineLostV1RequestSchema>;
export type AdminPipelineLostReasonsV1Response = z.infer<
  typeof AdminPipelineLostReasonsV1ResponseSchema
>;
export type AdminPipelineLostReasonUpsertV1Request = z.input<
  typeof AdminPipelineLostReasonUpsertV1RequestSchema
>;
