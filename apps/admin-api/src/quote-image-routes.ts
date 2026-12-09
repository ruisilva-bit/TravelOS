import {
  CommonsImportRefusedError,
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  PlaceLookupUnavailableError,
  QuoteImageRejectedError,
  type StaffQuoteImageOperations,
} from "@travelos/backend-core";
import {
  AdminCommonsImportV1RequestSchema,
  AdminPixabayImportV1RequestSchema,
  AdminQuoteImageDeleteQuerySchema,
  AdminQuoteImageListV1ResponseSchema,
  AdminQuoteImagePatchV1RequestSchema,
  AdminQuoteImageV1Schema,
} from "@travelos/contracts/admin";

import {
  handle,
  cookieOf,
  idParam,
  noQuery,
  parseBody,
  readOnly,
  reject,
  requireOrigin,
  serialize,
} from "./quote-routes.js";
import {
  send,
  type AdminExpressApplication,
  type AdminRouteOptions,
  type HttpHandler,
  type IncomingHttpRequest,
  type OutgoingHttpResponse,
} from "./admin-route-http.js";

/** Content type of an upload: the first part before any parameter, lower case; null when absent. */
export const declaredType = (request: IncomingHttpRequest): string | null => {
  const raw = request.headers["content-type"];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const type = (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return type.length === 0 ? null : type;
};

/**
 * Sends the fixed answer of a refused upload or free-photo import (upstream text never reaches the client);
 * false when the error is not one of them.
 */
export const answerImageError = (response: OutgoingHttpResponse, error: unknown): boolean => {
  if (error instanceof QuoteImageRejectedError) {
    send(response, error.reason === "TOO_LARGE" ? 413 : 415, {
      error: "INVALID_FILE",
      reason: error.reason,
    });
    return true;
  }
  if (error instanceof CommonsImportRefusedError) {
    send(response, 422, { error: "COMMONS_NOT_IMPORTABLE" });
    return true;
  }
  if (error instanceof PixabayImportRefusedError) {
    send(response, 422, { error: "PIXABAY_NOT_IMPORTABLE" });
    return true;
  }
  if (error instanceof PixabayNotConfiguredError) {
    send(response, 503, { error: "PIXABAY_NOT_CONFIGURED" });
    return true;
  }
  if (error instanceof PlaceLookupUnavailableError) {
    send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
    return true;
  }
  return false;
};

/**
 * Pictures of a quote (prints, photos). Reads need quote.view, writes need quote.edit and a canonical Origin.
 * The bytes travel raw (image/png, image/jpeg, image/webp, at most 10 MB) and are checked by content.
 */
export const registerAdminQuoteImageRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffQuoteImageOperations | undefined = options.quoteImageOperations;
  if (operations === undefined) return;
  const remove = (path: string, handler: HttpHandler): void => {
    if (application.delete === undefined) throw new Error("Admin HTTP adapter must support DELETE");
    application.delete(path, handler);
  };

  application.get(
    "/api/admin/quotes/:quoteId/images",
    handle(async (request, response) => {
      readOnly(request, options);
      noQuery(request);
      const listing = await operations.listImages(cookieOf(request), idParam(request, "quoteId"));
      if (listing === null) {
        response.status(404).end();
        return;
      }
      send(response, 200, AdminQuoteImageListV1ResponseSchema.parse(serialize(listing)));
    }),
  );

  application.post(
    "/api/admin/quotes/:quoteId/images",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const quoteId = idParam(request, "quoteId");
      // The raw parser fills the body only for the allowed image types; anything else leaves no buffer.
      if (!(request.body instanceof Uint8Array)) {
        send(response, 415, { error: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
        return;
      }
      let created;
      try {
        created = await operations.uploadImage(cookieOf(request), quoteId, {
          mime: declaredType(request),
          bytes: request.body,
        });
      } catch (error) {
        if (answerImageError(response, error)) return;
        throw error;
      }
      if (created === null) {
        response.status(404).end();
        return;
      }
      send(response, 201, AdminQuoteImageV1Schema.parse(serialize(created)));
    }),
  );

  application.post(
    "/api/admin/quotes/:quoteId/images/from-commons",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const quoteId = idParam(request, "quoteId");
      const body = parseBody(AdminCommonsImportV1RequestSchema, request.body);
      let created;
      try {
        created = await operations.importFromCommons(cookieOf(request), quoteId, body.fileTitle);
      } catch (error) {
        if (answerImageError(response, error)) return;
        throw error;
      }
      if (created === null) {
        response.status(404).end();
        return;
      }
      send(response, 201, AdminQuoteImageV1Schema.parse(serialize(created)));
    }),
  );

  application.post(
    "/api/admin/quotes/:quoteId/images/from-pixabay",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const quoteId = idParam(request, "quoteId");
      const body = parseBody(AdminPixabayImportV1RequestSchema, request.body);
      let created;
      try {
        created = await operations.importFromPixabay(cookieOf(request), quoteId, body.pixabayId);
      } catch (error) {
        if (answerImageError(response, error)) return;
        throw error;
      }
      if (created === null) {
        response.status(404).end();
        return;
      }
      send(response, 201, AdminQuoteImageV1Schema.parse(serialize(created)));
    }),
  );

  application.get(
    "/api/admin/quotes/:quoteId/images/:imageId/content",
    handle(async (request, response) => {
      readOnly(request, options);
      noQuery(request);
      const image = await operations.readImage(
        cookieOf(request),
        idParam(request, "quoteId"),
        idParam(request, "imageId"),
      );
      if (image === null) {
        response.status(404).end();
        return;
      }
      response.setHeader("Content-Type", image.mime);
      // The one staff response that may be cached: the bytes of a picture id never change. The global no-store
      // middleware exempts exactly this route (see isPrivateCacheablePath in http-security.ts).
      response.setHeader("Cache-Control", "private, max-age=86400, immutable");
      response.setHeader("Content-Disposition", "inline");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Length", String(image.bytes.length));
      response.status(200).end(image.bytes);
    }),
  );

  application.patch(
    "/api/admin/quotes/:quoteId/images/:imageId",
    handle(async (request, response) => {
      requireOrigin(request, options);
      const quoteId = idParam(request, "quoteId");
      const imageId = idParam(request, "imageId");
      const { expectedLockVersion, ...patch } = parseBody(
        AdminQuoteImagePatchV1RequestSchema,
        request.body,
      );
      const updated = await operations.updateImage(cookieOf(request), quoteId, imageId, {
        expectedLockVersion: BigInt(expectedLockVersion),
        patch,
      });
      send(response, 200, AdminQuoteImageV1Schema.parse(serialize(updated)));
    }),
  );

  remove(
    "/api/admin/quotes/:quoteId/images/:imageId",
    handle(async (request, response) => {
      requireOrigin(request, options);
      // Optional ?expectedLockVersion=<n>: when present the delete is a compare-and-set on that picture.
      const query = request.query ?? {};
      const keys = Object.keys(query);
      let expected: bigint | undefined;
      if (keys.length > 0) {
        try {
          expected = BigInt(parseBody(AdminQuoteImageDeleteQuerySchema, query).expectedLockVersion);
        } catch {
          // Anything that is not a lock version (the lock schema even throws on text that is not a number).
          return reject(400);
        }
      }
      await operations.deleteImage(
        cookieOf(request),
        idParam(request, "quoteId"),
        idParam(request, "imageId"),
        expected,
      );
      response.status(204).end();
    }),
  );
};
