import {
  asOpaqueId,
  PipelineInvalidLostReasonError,
  PipelineInvalidStageError,
  PipelineLastOfTypeError,
  PipelineLostReasonNotFoundError,
  PipelineNoTargetError,
  PipelineStageInUseError,
  PipelineStageNotFoundError,
  PipelineStaleError,
  type OpaqueId,
  type PipelineBoard,
  type PipelineBoardLead,
  type PipelineStageView,
  type PipelineLostReasonView,
  type StaffPipelineOperations,
} from "@travelos/backend-core";
import { createUuidV7 } from "@travelos/database";
import {
  AdminPipelineAutomationSetV1RequestSchema,
  AdminPipelineAutomationsV1ResponseSchema,
  AdminPipelineBoardV1QuerySchema,
  AdminPipelineBoardV1ResponseSchema,
  AdminPipelineEventSchema,
  AdminPipelineIdV1ResponseSchema,
  AdminPipelineLostReasonUpsertV1RequestSchema,
  AdminPipelineLostReasonsV1ResponseSchema,
  AdminPipelineLostV1RequestSchema,
  AdminPipelineMoveV1RequestSchema,
  AdminPipelineOkV1ResponseSchema,
  AdminPipelineStageUpsertV1RequestSchema,
  AdminPipelineStagesV1ResponseSchema,
} from "@travelos/contracts/admin";

import {
  badRequest,
  idFrom,
  runHandler,
  send,
  surfaceRejectionStatus,
  type AdminExpressApplication,
  type AdminRouteOptions,
  type HttpHandler,
  type IncomingHttpRequest,
  type OutgoingHttpResponse,
} from "./admin-route-http.js";
import { headersFor } from "./request-boundary.js";

/** Thrown inside a pipeline route to end it with a status before any use case runs. */
class PipelineRouteReject extends Error {
  constructor(readonly status: 400 | 403 | 404) {
    super("pipeline route rejected");
  }
}

const reject = (status: 400 | 403 | 404): never => {
  throw new PipelineRouteReject(status);
};

const readOnly = (request: IncomingHttpRequest, options: AdminRouteOptions): void => {
  const rejection = surfaceRejectionStatus(request, options.policy, false);
  if (rejection !== null) reject(rejection);
};

const requireOrigin = (request: IncomingHttpRequest, options: AdminRouteOptions): void => {
  const rejection = surfaceRejectionStatus(request, options.policy, true);
  if (rejection !== null) reject(rejection);
};

const cookieOf = (request: IncomingHttpRequest): unknown => headersFor(request).get("cookie");

/** Any Zod schema fits this shape; the route module does not depend on Zod directly. */
interface BodySchema<T> {
  safeParse(
    value: unknown,
  ): { readonly success: true; readonly data: T } | { readonly success: false };
}

const parseWith = <T>(schema: BodySchema<T>, value: unknown): T => {
  const parsed = schema.safeParse(value ?? {});
  return parsed.success ? parsed.data : reject(400);
};

const leadIdParam = (request: IncomingHttpRequest): OpaqueId =>
  idFrom(request.params?.["leadId"]) ?? reject(400);

const idParam = (request: IncomingHttpRequest, name: string): OpaqueId =>
  idFrom(request.params?.[name]) ?? reject(400);

/** Server-side UUIDv7 for rows the staff member creates; the client never invents identifiers. */
const newId = (): OpaqueId => createUuidV7();

/** Lock versions cross the wire as decimal strings and enter the use cases as bigint. */
const lockVersionOf = (value: string | null): bigint | null =>
  value === null ? null : BigInt(value);

/**
 * Maps the pipeline's typed outcomes to the public vocabulary. Anything else is not ours to answer
 * and falls through to the shared handler (authorization, Lead not found, validation).
 */
const pipelineErrorResponse = (
  error: unknown,
): { readonly status: number; readonly body?: unknown } | null => {
  if (error instanceof PipelineStaleError) return { status: 409, body: { error: "STALE" } };
  if (error instanceof PipelineLastOfTypeError) {
    return { status: 409, body: { error: "LAST_OF_TYPE" } };
  }
  if (error instanceof PipelineStageInUseError) {
    return {
      status: 409,
      body: { error: error.usage === "AUTOMATION" ? "AUTOMATION_TARGET" : "IN_USE" },
    };
  }
  if (error instanceof PipelineInvalidStageError) {
    return { status: 422, body: { error: "INVALID_STAGE" } };
  }
  if (error instanceof PipelineInvalidLostReasonError) {
    return { status: 422, body: { error: "INVALID_LOST_REASON" } };
  }
  if (error instanceof PipelineNoTargetError) return { status: 422, body: { error: "NO_TARGET" } };
  if (
    error instanceof PipelineStageNotFoundError ||
    error instanceof PipelineLostReasonNotFoundError
  ) {
    return { status: 404 };
  }
  return null;
};

const handle =
  (
    work: (request: IncomingHttpRequest, response: OutgoingHttpResponse) => Promise<void>,
  ): HttpHandler =>
  (request, response, next) =>
    runHandler(
      async () => {
        try {
          await work(request, response);
        } catch (error) {
          if (error instanceof PipelineRouteReject) {
            if (error.status === 400) badRequest(response);
            else response.status(error.status).end();
            return;
          }
          const mapped = pipelineErrorResponse(error);
          if (mapped === null) throw error;
          if (mapped.body === undefined) response.status(mapped.status).end();
          else send(response, mapped.status, mapped.body);
        }
      },
      response,
      next,
    );

const cardOf = (lead: PipelineBoardLead) => ({
  leadId: lead.id,
  customerName: lead.customerName,
  destination: lead.destination,
  startDate: lead.startDate,
  endDate: lead.endDate,
  valueMinor: lead.valueMinor === null ? null : lead.valueMinor.toString(),
  valueCurrencyCode: lead.valueCurrencyCode,
  daysInStage: lead.daysInStage,
  tags: [...lead.tags],
  lockVersion: lead.lockVersion.toString(),
});

/** Columns in stage order; each card sits in the column of its stage. */
const boardOf = (board: PipelineBoard) => ({
  stages: board.stages.map((stage) => ({
    id: stage.id,
    name: stage.name,
    color: stage.color,
    type: stage.type,
    position: stage.position,
    archived: stage.archived,
    cards: board.leads.filter((lead) => lead.stageId === stage.id).map(cardOf),
  })),
});

const stageOf = (stage: PipelineStageView) => ({
  id: stage.id,
  name: stage.name,
  color: stage.color,
  position: stage.position,
  type: stage.type,
  archived: stage.archived,
  lockVersion: stage.lockVersion.toString(),
});

const reasonOf = (reason: PipelineLostReasonView) => ({
  id: reason.id,
  label: reason.label,
  position: reason.position,
  archived: reason.archived,
  lockVersion: reason.lockVersion.toString(),
});

const OK = AdminPipelineOkV1ResponseSchema.parse({ ok: true });

export const registerAdminPipelineRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  if (options.pipelineOperations === undefined) return;
  const operations: StaffPipelineOperations = options.pipelineOperations;

  application.get(
    "/api/admin/pipeline/board",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseWith(AdminPipelineBoardV1QuerySchema, request.query);
      const board = await operations.listBoard(cookieOf(request), {
        stageId: null,
        search: query.q ?? null,
        tag: query.tag ?? null,
      });
      send(response, 200, AdminPipelineBoardV1ResponseSchema.parse(boardOf(board)));
    }),
  );

  application.post(
    "/api/admin/leads/:leadId/move",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const leadId = leadIdParam(request);
      const body = parseWith(AdminPipelineMoveV1RequestSchema, request.body);
      await operations.moveCard(cookieOf(request), leadId, {
        expectedLockVersion: BigInt(body.expectedLockVersion),
        toStageId: asOpaqueId(body.toStageId),
      });
      send(response, 200, OK);
    }),
  );

  application.post(
    "/api/admin/leads/:leadId/lost",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const leadId = leadIdParam(request);
      const body = parseWith(AdminPipelineLostV1RequestSchema, request.body);
      await operations.markLost(cookieOf(request), leadId, {
        expectedLockVersion: BigInt(body.expectedLockVersion),
        lostReasonId: asOpaqueId(body.lostReasonId),
        note: body.note ?? null,
      });
      send(response, 200, OK);
    }),
  );

  application.post(
    "/api/admin/leads/:leadId/deposit-received",
    handle(async (request, response) => {
      requireOrigin(request, options);
      await operations.markDepositReceived(cookieOf(request), leadIdParam(request));
      send(response, 200, OK);
    }),
  );

  application.post(
    "/api/admin/leads/:leadId/deposit-not-received",
    handle(async (request, response) => {
      requireOrigin(request, options);
      await operations.markDepositNotReceived(cookieOf(request), leadIdParam(request));
      send(response, 200, OK);
    }),
  );

  application.get(
    "/api/admin/pipeline/stages",
    handle(async (request, response) => {
      readOnly(request, options);
      const stages = await operations.listStages(cookieOf(request));
      send(
        response,
        200,
        AdminPipelineStagesV1ResponseSchema.parse({ stages: stages.map(stageOf) }),
      );
    }),
  );

  application.put(
    "/api/admin/pipeline/stages",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const body = parseWith(AdminPipelineStageUpsertV1RequestSchema, request.body);
      // A new stage gets its identifier here; an existing one keeps the id it was sent with.
      const stageId = body.stageId === null ? newId() : asOpaqueId(body.stageId);
      await operations.upsertStage(cookieOf(request), {
        stageId,
        expectedLockVersion: lockVersionOf(body.expectedLockVersion),
        name: body.name,
        color: body.color,
        position: body.position,
        type: body.type,
      });
      send(response, 200, AdminPipelineIdV1ResponseSchema.parse({ id: stageId }));
    }),
  );

  application.post(
    "/api/admin/pipeline/stages/:stageId/archive",
    handle(async (request, response) => {
      requireOrigin(request, options);
      await operations.archiveStage(cookieOf(request), idParam(request, "stageId"));
      send(response, 200, OK);
    }),
  );

  application.get(
    "/api/admin/pipeline/automations",
    handle(async (request, response) => {
      readOnly(request, options);
      const automations = await operations.listAutomations(cookieOf(request));
      send(
        response,
        200,
        AdminPipelineAutomationsV1ResponseSchema.parse({
          automations: automations.map((automation) => ({
            event: automation.event,
            stageId: automation.stageId,
          })),
        }),
      );
    }),
  );

  application.put(
    "/api/admin/pipeline/automations/:event",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const event = parseWith(AdminPipelineEventSchema, request.params?.["event"]);
      const body = parseWith(AdminPipelineAutomationSetV1RequestSchema, request.body);
      await operations.setAutomation(
        cookieOf(request),
        event,
        body.stageId === null ? null : asOpaqueId(body.stageId),
      );
      send(response, 200, OK);
    }),
  );

  application.get(
    "/api/admin/pipeline/lost-reasons",
    handle(async (request, response) => {
      readOnly(request, options);
      const reasons = await operations.listLostReasons(cookieOf(request));
      send(
        response,
        200,
        AdminPipelineLostReasonsV1ResponseSchema.parse({ reasons: reasons.map(reasonOf) }),
      );
    }),
  );

  application.put(
    "/api/admin/pipeline/lost-reasons",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const body = parseWith(AdminPipelineLostReasonUpsertV1RequestSchema, request.body);
      const reasonId = body.reasonId === null ? newId() : asOpaqueId(body.reasonId);
      await operations.upsertLostReason(cookieOf(request), {
        reasonId,
        expectedLockVersion: lockVersionOf(body.expectedLockVersion),
        label: body.label,
        position: body.position,
      });
      send(response, 200, AdminPipelineIdV1ResponseSchema.parse({ id: reasonId }));
    }),
  );

  application.post(
    "/api/admin/pipeline/lost-reasons/:reasonId/archive",
    handle(async (request, response) => {
      requireOrigin(request, options);
      await operations.archiveLostReason(cookieOf(request), idParam(request, "reasonId"));
      send(response, 200, OK);
    }),
  );
};
