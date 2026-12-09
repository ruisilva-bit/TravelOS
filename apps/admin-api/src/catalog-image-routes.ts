import {
  CommonsImportRefusedError,
  PlaceLookupUnavailableError,
  QuoteImageRejectedError,
  type StaffCatalogImageOperations,
} from "@travelos/backend-core";
import {
  AdminCatalogImageDeleteQuerySchema,
  AdminCatalogImageListV1ResponseSchema,
  AdminCatalogImagePatchV1RequestSchema,
  AdminCatalogImageV1Schema,
  AdminCommonsImportV1RequestSchema,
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
  type OutgoingHttpResponse,
} from "./admin-route-http.js";
import { declaredType } from "./quote-image-routes.js";

/** Sends the fixed answer of a refused picture upload or import; false when the error is not one of them. */
export const answerImageError = (response: OutgoingHttpResponse, error: unknown): boolean => {
  if (error instanceof QuoteImageRejectedError) {
    send(response, error.reason === "TOO_LARGE" ? 413 : 415, {
      error: "INVALID_FILE",
      reason: error.reason,
    });
    return true;
  }
  // Upstream text never reaches the client: a fixed code for each refusal.
  if (error instanceof CommonsImportRefusedError) {
    send(response, 422, { error: "COMMONS_NOT_IMPORTABLE" });
    return true;
  }
  if (error instanceof PlaceLookupUnavailableError) {
    send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
    return true;
  }
  return false;
};

/**
 * Pictures of a catalog item (at most 12). Reads need quote.view, writes need quote.edit and a canonical Origin.
 * The bytes travel raw (image/png, image/jpeg, image/webp, at most 10 MB) and are checked by content.
 */
export const registerAdminCatalogImageRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffCatalogImageOperations | undefined = options.catalogImageOperations;
  if (operations === undefined) return;
  const remove = (path: string, handler: HttpHandler): void => {
    if (application.delete === undefined) throw new Error("Admin HTTP adapter must support DELETE");
    application.delete(path, handler);
  };
  const base = "/api/admin/catalog/:itemId/images";

  application.get(
    base,
    handle(async (request, response) => {
      readOnly(request, options);
      noQuery(request);
      const listing = await operations.listImages(cookieOf(request), idParam(request, "itemId"));
      if (listing === null) {
        response.status(404).end();
        return;
      }
      send(response, 200, AdminCatalogImageListV1ResponseSchema.parse(serialize(listing)));
    }),
  );

  application.post(
    base,
    handle(async (request, response) => {
      requireOrigin(request, options);
      const itemId = idParam(request, "itemId");
      // The raw parser fills the body only for the allowed image types; anything else leaves no buffer.
      if (!(request.body instanceof Uint8Array)) {
        send(response, 415, { error: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
        return;
      }
      let created;
      try {
        created = await operations.uploadImage(cookieOf(request), itemId, {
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
      send(response, 201, AdminCatalogImageV1Schema.parse(serialize(created)));
    }),
  );

  application.post(
    `${base}/from-commons`,
    handle(async (request, response) => {
      requireOrigin(request, options);
      const itemId = idParam(request, "itemId");
      const body = parseBody(AdminCommonsImportV1RequestSchema, request.body);
      let created;
      try {
        created = await operations.importFromCommons(cookieOf(request), itemId, body.fileTitle);
      } catch (error) {
        if (answerImageError(response, error)) return;
        throw error;
      }
      if (created === null) {
        response.status(404).end();
        return;
      }
      send(response, 201, AdminCatalogImageV1Schema.parse(serialize(created)));
    }),
  );

  application.get(
    `${base}/:imageId/content`,
    handle(async (request, response) => {
      readOnly(request, options);
      noQuery(request);
      const image = await operations.readImage(
        cookieOf(request),
        idParam(request, "itemId"),
        idParam(request, "imageId"),
      );
      if (image === null) {
        response.status(404).end();
        return;
      }
      response.setHeader("Content-Type", image.mime);
      // Like quote pictures: the bytes of a picture id never change (see isPrivateCacheablePath).
      response.setHeader("Cache-Control", "private, max-age=86400, immutable");
      response.setHeader("Content-Disposition", "inline");
      response.setHeader("X-Content-Type-Options", "nosniff");
      response.setHeader("Content-Length", String(image.bytes.length));
      response.status(200).end(image.bytes);
    }),
  );

  application.patch(
    `${base}/:imageId`,
    handle(async (request, response) => {
      requireOrigin(request, options);
      const { expectedLockVersion, ...patch } = parseBody(
        AdminCatalogImagePatchV1RequestSchema,
        request.body,
      );
      const updated = await operations.updateImage(
        cookieOf(request),
        idParam(request, "itemId"),
        idParam(request, "imageId"),
        { expectedLockVersion: BigInt(expectedLockVersion), patch },
      );
      send(response, 200, AdminCatalogImageV1Schema.parse(serialize(updated)));
    }),
  );

  remove(
    `${base}/:imageId`,
    handle(async (request, response) => {
      requireOrigin(request, options);
      // Optional ?expectedLockVersion=<n>: when present the delete is a compare-and-set on that picture.
      const query = request.query ?? {};
      let expected: bigint | undefined;
      if (Object.keys(query).length > 0) {
        try {
          expected = BigInt(
            parseBody(AdminCatalogImageDeleteQuerySchema, query).expectedLockVersion,
          );
        } catch {
          return reject(400);
        }
      }
      await operations.deleteImage(
        cookieOf(request),
        idParam(request, "itemId"),
        idParam(request, "imageId"),
        expected,
      );
      response.status(204).end();
    }),
  );
};
