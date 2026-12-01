import {
  OptimisticConflictError,
  RequestFormNotFoundError,
  RequestFormNotPublishedError,
  RequestFormSlugTakenError,
  type RequestFormDetail,
  type RequestFormSummary,
  type StaffRequestFormOperations,
} from "@travelos/backend-core";
import { createUuidV7 } from "@travelos/database";
import {
  defaultRequestFormDraft,
  AdminRequestFormCreateV1RequestSchema,
  AdminRequestFormDraftUpdateV1RequestSchema,
  AdminRequestFormIdV1ResponseSchema,
  AdminRequestFormLockV1RequestSchema,
  AdminRequestFormV1ResponseSchema,
  AdminRequestFormsV1ResponseSchema,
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

/** Typed outcomes of the request form use cases. Anything else falls through to the shared handler. */
const formErrorResponse = (
  error: unknown,
): { readonly status: number; readonly body?: unknown } | null => {
  if (error instanceof RequestFormNotFoundError) return { status: 404 };
  if (error instanceof RequestFormSlugTakenError)
    return { status: 409, body: { error: "SLUG_TAKEN" } };
  if (error instanceof RequestFormNotPublishedError) {
    return { status: 409, body: { error: "NOT_PUBLISHED" } };
  }
  if (error instanceof OptimisticConflictError) return { status: 409, body: { error: "STALE" } };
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
          const mapped = formErrorResponse(error);
          if (mapped === null) throw error;
          if (mapped.body === undefined) response.status(mapped.status).end();
          else send(response, mapped.status, mapped.body);
        }
      },
      response,
      next,
    );

const cookieOf = (request: IncomingHttpRequest): unknown => headersFor(request).get("cookie");

const formIdParam = (request: IncomingHttpRequest) => idFrom(request.params?.["formId"]);

const summaryOf = (form: RequestFormSummary) => ({
  formId: form.formId,
  slug: form.slug,
  title: form.title,
  isAccepting: form.isAccepting,
  latestVersion: form.latestVersion,
  lockVersion: form.lockVersion.toString(),
  updatedAt: form.updatedAt.toISOString(),
});

const detailOf = (form: RequestFormDetail) =>
  AdminRequestFormV1ResponseSchema.parse({
    formId: form.formId,
    slug: form.slug,
    isAccepting: form.isAccepting,
    latestVersion: form.latestVersion,
    lockVersion: form.lockVersion.toString(),
    draft: form.draft,
    publishedVersion:
      form.publishedVersion === null
        ? null
        : {
            version: form.publishedVersion.version,
            publishedAt: form.publishedVersion.publishedAt.toISOString(),
            definition: form.publishedVersion.definition,
          },
  });

export const registerAdminFormRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  if (options.formOperations === undefined) return;
  const operations: StaffRequestFormOperations = options.formOperations;

  application.get(
    "/api/admin/forms",
    handle(async (request, response) => {
      const rejection = surfaceRejectionStatus(request, options.policy, false);
      if (rejection !== null) {
        response.status(rejection).end();
        return;
      }
      const forms = await operations.listForms(cookieOf(request));
      send(response, 200, AdminRequestFormsV1ResponseSchema.parse({ forms: forms.map(summaryOf) }));
    }),
  );

  application.post(
    "/api/admin/forms",
    handle(async (request, response) => {
      const rejection = surfaceRejectionStatus(request, options.policy, true);
      if (rejection !== null) {
        response.status(rejection).end();
        return;
      }
      const parsed = AdminRequestFormCreateV1RequestSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        badRequest(response);
        return;
      }
      // The server assigns the identifier; the new form starts from the standard travel-request draft.
      const formId = createUuidV7();
      await operations.createForm(cookieOf(request), {
        formId,
        slug: parsed.data.slug,
        draft: defaultRequestFormDraft(parsed.data.title),
      });
      send(response, 200, AdminRequestFormIdV1ResponseSchema.parse({ formId }));
    }),
  );

  application.get(
    "/api/admin/forms/:formId",
    handle(async (request, response) => {
      const rejection = surfaceRejectionStatus(request, options.policy, false);
      if (rejection !== null) {
        response.status(rejection).end();
        return;
      }
      const formId = formIdParam(request);
      if (formId === null) {
        badRequest(response);
        return;
      }
      send(response, 200, detailOf(await operations.getForm(cookieOf(request), formId)));
    }),
  );

  application.put(
    "/api/admin/forms/:formId/draft",
    handle(async (request, response) => {
      const rejection = surfaceRejectionStatus(request, options.policy, true);
      if (rejection !== null) {
        response.status(rejection).end();
        return;
      }
      const formId = formIdParam(request);
      const parsed = AdminRequestFormDraftUpdateV1RequestSchema.safeParse(request.body ?? {});
      if (formId === null || !parsed.success) {
        badRequest(response);
        return;
      }
      const form = await operations.updateDraft(cookieOf(request), formId, {
        expectedLockVersion: BigInt(parsed.data.expectedLockVersion),
        draft: parsed.data.draft,
      });
      send(response, 200, detailOf(form));
    }),
  );

  for (const action of ["publish", "unpublish"] as const) {
    application.post(
      `/api/admin/forms/:formId/${action}`,
      handle(async (request, response) => {
        const rejection = surfaceRejectionStatus(request, options.policy, true);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const formId = formIdParam(request);
        const parsed = AdminRequestFormLockV1RequestSchema.safeParse(request.body ?? {});
        if (formId === null || !parsed.success) {
          badRequest(response);
          return;
        }
        const input = { expectedLockVersion: BigInt(parsed.data.expectedLockVersion) };
        const form =
          action === "publish"
            ? await operations.publish(cookieOf(request), formId, input)
            : await operations.unpublish(cookieOf(request), formId, input);
        send(response, 200, detailOf(form));
      }),
    );
  }
};
