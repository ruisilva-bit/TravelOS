import { PlaceLookupUnavailableError, type StaffPlaceOperations } from "@travelos/backend-core";
import {
  AdminPlacePhotoSearchV1QuerySchema,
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
};
