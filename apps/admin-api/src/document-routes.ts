import {
  asOpaqueId,
  type DownloadedDocument,
  type StaffDocumentOperations,
} from "@travelos/backend-core";
import {
  AdminDocumentMetaV1Schema,
  AdminLeadTravellersV1ResponseSchema,
  AdminPipelineOkV1ResponseSchema,
  AdminTripDocsPublishV1ResponseSchema,
  AdminTripDocsUnpublishV1ResponseSchema,
  AdminTripDocumentUploadV1QuerySchema,
  AdminTripDocumentsV1ResponseSchema,
} from "@travelos/contracts/admin";

import {
  badRequest,
  idFrom,
  runHandler,
  send,
  surfaceRejectionStatus,
  type AdminExpressApplication,
  type AdminRouteOptions,
  type IncomingHttpRequest,
  type OutgoingHttpResponse,
} from "./admin-route-http.js";
import { headersFor } from "./request-boundary.js";

/** ASCII fallback plus the RFC 5987 UTF-8 name, so a file name can never break the header. */
export const attachmentDisposition = (filename: string): string => {
  const fallback = filename.replace(/[^A-Za-z0-9._-]/gu, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

/** The decrypted bytes go out as an attachment that the browser must not sniff, cache or render inline. */
const sendAttachment = (response: OutgoingHttpResponse, document: DownloadedDocument): void => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("Content-Type", document.mime);
  response.setHeader("Content-Disposition", attachmentDisposition(document.filename));
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Content-Length", String(document.bytes.length));
  response.status(200).end(document.bytes);
};

const firstHeader = (request: IncomingHttpRequest, name: string): string | null => {
  const value = request.headers[name];
  const text = Array.isArray(value) ? value[0] : value;
  return typeof text === "string" ? text : null;
};

/** Traveller documents (sensitive) and the trip documentation. */
export const registerAdminDocumentRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffDocumentOperations | undefined = options.documentOperations;
  if (operations === undefined) return;
  const cookieOf = (request: IncomingHttpRequest): string | null =>
    headersFor(request).get("cookie");
  const guarded = (
    request: IncomingHttpRequest,
    response: OutgoingHttpResponse,
    mutates: boolean,
  ): boolean => {
    const rejection = surfaceRejectionStatus(request, options.policy, mutates);
    if (rejection !== null) {
      response.status(rejection).end();
      return false;
    }
    return true;
  };

  application.get("/api/admin/leads/:leadId/travellers", (request, response, next) => {
    runHandler(
      async () => {
        const leadId = idFrom(request.params?.leadId);
        if (leadId === null) return badRequest(response);
        if (!guarded(request, response, false)) return;
        const travellers = await operations.readLeadTravellers(cookieOf(request), leadId);
        if (travellers === null) {
          response.status(404).end();
          return;
        }
        send(response, 200, AdminLeadTravellersV1ResponseSchema.parse(travellers));
      },
      response,
      next,
    );
  });

  application.get("/api/admin/documents/:documentId/download", (request, response, next) => {
    runHandler(
      async () => {
        const documentId = idFrom(request.params?.documentId);
        if (documentId === null) return badRequest(response);
        if (!guarded(request, response, false)) return;
        const document = await operations.downloadPersonDocument(cookieOf(request), documentId);
        if (document === null) {
          response.status(404).end();
          return;
        }
        sendAttachment(response, document);
      },
      response,
      next,
    );
  });

  application.get("/api/admin/trips/:tripId/documents", (request, response, next) => {
    runHandler(
      async () => {
        const tripId = idFrom(request.params?.tripId);
        if (tripId === null) return badRequest(response);
        if (!guarded(request, response, false)) return;
        const listing = await operations.listTripDocuments(cookieOf(request), tripId);
        if (listing === null) {
          response.status(404).end();
          return;
        }
        send(
          response,
          200,
          AdminTripDocumentsV1ResponseSchema.parse({
            documents: listing.documents,
            activeLinks: listing.activeLinks,
            published: listing.activeLinks > 0,
          }),
        );
      },
      response,
      next,
    );
  });

  application.post("/api/admin/trips/:tripId/documents", (request, response, next) => {
    runHandler(
      async () => {
        const tripId = idFrom(request.params?.tripId);
        const query = AdminTripDocumentUploadV1QuerySchema.safeParse(request.query ?? {});
        if (tripId === null || !query.success) return badRequest(response);
        if (!guarded(request, response, true)) return;
        // The raw parser fills the body only for the three allowed types; anything else leaves no buffer.
        if (!(request.body instanceof Uint8Array)) {
          send(response, 415, { error: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
          return;
        }
        const contentType =
          (firstHeader(request, "content-type") ?? "").split(";")[0]?.trim() ?? "";
        const created = await operations.uploadTripDocument(cookieOf(request), tripId, {
          filename: query.data.filename,
          mime: contentType.length === 0 ? null : contentType,
          bytes: request.body,
        });
        if (created === null) {
          response.status(404).end();
          return;
        }
        send(response, 201, AdminDocumentMetaV1Schema.parse(created));
      },
      response,
      next,
    );
  });

  application.get(
    "/api/admin/trips/:tripId/documents/:documentId/download",
    (request, response, next) => {
      runHandler(
        async () => {
          const tripId = idFrom(request.params?.tripId);
          const documentId = idFrom(request.params?.documentId);
          if (tripId === null || documentId === null) return badRequest(response);
          if (!guarded(request, response, false)) return;
          const document = await operations.downloadTripDocument(
            cookieOf(request),
            tripId,
            documentId,
          );
          if (document === null) {
            response.status(404).end();
            return;
          }
          sendAttachment(response, document);
        },
        response,
        next,
      );
    },
  );

  const registerDelete = application.delete?.bind(application);
  if (registerDelete === undefined) throw new Error("Admin HTTP adapter must support DELETE");
  registerDelete("/api/admin/trips/:tripId/documents/:documentId", (request, response, next) => {
    runHandler(
      async () => {
        const tripId = idFrom(request.params?.tripId);
        const documentId = idFrom(request.params?.documentId);
        if (tripId === null || documentId === null) return badRequest(response);
        if (!guarded(request, response, true)) return;
        const removed = await operations.deleteTripDocument(cookieOf(request), tripId, documentId);
        if (!removed) {
          response.status(404).end();
          return;
        }
        send(response, 200, AdminPipelineOkV1ResponseSchema.parse({ ok: true }));
      },
      response,
      next,
    );
  });

  application.post("/api/admin/trips/:tripId/documents/publish", (request, response, next) => {
    runHandler(
      async () => {
        const tripId = idFrom(request.params?.tripId);
        if (tripId === null) return badRequest(response);
        if (!guarded(request, response, true)) return;
        const result = await operations.publishTripDocuments(cookieOf(request), asOpaqueId(tripId));
        if (result === null) {
          response.status(404).end();
          return;
        }
        send(response, 200, AdminTripDocsPublishV1ResponseSchema.parse(result));
      },
      response,
      next,
    );
  });

  application.post("/api/admin/trips/:tripId/documents/unpublish", (request, response, next) => {
    runHandler(
      async () => {
        const tripId = idFrom(request.params?.tripId);
        if (tripId === null) return badRequest(response);
        if (!guarded(request, response, true)) return;
        const result = await operations.unpublishTripDocuments(cookieOf(request), tripId);
        if (result === null) {
          response.status(404).end();
          return;
        }
        send(response, 200, AdminTripDocsUnpublishV1ResponseSchema.parse(result));
      },
      response,
      next,
    );
  });
};
