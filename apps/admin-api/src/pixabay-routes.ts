import {
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  PlaceLookupUnavailableError,
  type StaffPixabayOperations,
} from "@travelos/backend-core";
import {
  AdminPixabaySearchV1QuerySchema,
  AdminPixabaySearchV1ResponseSchema,
  AdminPixabayThumbV1QuerySchema,
} from "@travelos/contracts/admin";

import { send, type AdminExpressApplication, type AdminRouteOptions } from "./admin-route-http.js";
import { cookieOf, handle, parseBody, readOnly, serialize } from "./quote-routes.js";

/** Pixabay photo search and thumbnails for staff (quote.view). The key and the upstream addresses stay here. */
export const registerAdminPixabayRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffPixabayOperations | undefined = options.pixabayOperations;
  if (operations === undefined) return;

  application.get(
    "/api/admin/places/pixabay",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPixabaySearchV1QuerySchema, request.query);
      try {
        const photos = await operations.searchPhotos(cookieOf(request), query);
        send(response, 200, AdminPixabaySearchV1ResponseSchema.parse(serialize({ photos })));
      } catch (error) {
        if (error instanceof PixabayNotConfiguredError) {
          send(response, 503, { error: "PIXABAY_NOT_CONFIGURED" });
          return;
        }
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
      }
    }),
  );

  // The browser never calls Pixabay: thumbnails come through here (cached in memory, then by the browser).
  application.get(
    "/api/admin/places/pixabay/thumb",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPixabayThumbV1QuerySchema, request.query);
      try {
        const thumb = await operations.readThumb(cookieOf(request), query);
        response.setHeader("Content-Type", thumb.mime);
        // Exempted from the global no-store rule (see isPrivateCacheablePath in http-security.ts).
        response.setHeader("Cache-Control", "private, max-age=86400");
        response.setHeader("Content-Disposition", "inline");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Length", String(thumb.bytes.length));
        response.status(200).end(thumb.bytes);
      } catch (error) {
        if (error instanceof PixabayImportRefusedError) {
          response.status(404).end();
          return;
        }
        if (error instanceof PixabayNotConfiguredError) {
          send(response, 503, { error: "PIXABAY_NOT_CONFIGURED" });
          return;
        }
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
      }
    }),
  );
};
