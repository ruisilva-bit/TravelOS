import {
  CommonsImportRefusedError,
  PlaceLookupUnavailableError,
  type StaffPlaceOperations,
} from "@travelos/backend-core";
import {
  AdminPlaceDetailsV1QuerySchema,
  AdminPlaceDetailsV1ResponseSchema,
  AdminPlacePhotoSearchV1QuerySchema,
  AdminPlacePhotoThumbV1QuerySchema,
  AdminPlacePhotoSearchV1ResponseSchema,
  AdminPlaceSearchV1QuerySchema,
  AdminPlaceSearchV1ResponseSchema,
} from "@travelos/contracts/admin";

import { send, type AdminExpressApplication, type AdminRouteOptions } from "./admin-route-http.js";
import { cookieOf, handle, parseBody, readOnly, serialize } from "./quote-routes.js";

/** Hotel and place search (OpenStreetMap) and free photos (Wikimedia Commons). Both need quote.view. */
export const registerAdminPlaceRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffPlaceOperations | undefined = options.placeOperations;
  if (operations === undefined) return;

  application.get(
    "/api/admin/places/search",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPlaceSearchV1QuerySchema, request.query);
      try {
        const places = await operations.searchPlaces(cookieOf(request), query);
        send(response, 200, AdminPlaceSearchV1ResponseSchema.parse(serialize({ places })));
      } catch (error) {
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
      }
    }),
  );

  // Stars and website of a chosen hotel (Photon has neither). Best effort: nulls when OSM cannot say.
  application.get(
    "/api/admin/places/details",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPlaceDetailsV1QuerySchema, request.query);
      const details = await operations.placeDetails(cookieOf(request), query);
      send(response, 200, AdminPlaceDetailsV1ResponseSchema.parse(serialize(details)));
    }),
  );

  application.get(
    "/api/admin/places/photos",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPlacePhotoSearchV1QuerySchema, request.query);
      try {
        const photos = await operations.searchPhotos(cookieOf(request), query);
        send(response, 200, AdminPlacePhotoSearchV1ResponseSchema.parse(serialize({ photos })));
      } catch (error) {
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
      }
    }),
  );

  // The browser never calls Wikimedia: thumbnails come through here (cached in memory, then by the browser).
  application.get(
    "/api/admin/places/photos/thumb",
    handle(async (request, response) => {
      readOnly(request, options);
      const query = parseBody(AdminPlacePhotoThumbV1QuerySchema, request.query);
      try {
        const thumb = await operations.readPhotoThumb(cookieOf(request), query);
        response.setHeader("Content-Type", thumb.mime);
        // Exempted from the global no-store rule (see isPrivateCacheablePath in http-security.ts).
        response.setHeader("Cache-Control", "private, max-age=86400");
        response.setHeader("Content-Disposition", "inline");
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("Content-Length", String(thumb.bytes.length));
        response.status(200).end(thumb.bytes);
      } catch (error) {
        if (error instanceof CommonsImportRefusedError) {
          response.status(404).end();
          return;
        }
        if (!(error instanceof PlaceLookupUnavailableError)) throw error;
        send(response, 502, { error: "LOOKUP_UNAVAILABLE" });
      }
    }),
  );
};
