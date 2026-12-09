import { registerAdminAgencyRoutes } from "./agency-routes.js";
import { registerAdminDocumentRoutes } from "./document-routes.js";
import { registerAdminFormRoutes } from "./form-routes.js";
import { registerAdminCrmRoutes } from "./crm-routes.js";
import { registerAdminItineraryRoutes } from "./itinerary-routes.js";
import { registerAdminLeadRoutes } from "./lead-routes.js";
import { registerAdminPipelineRoutes } from "./pipeline-routes.js";
import { registerAdminPostAcceptanceRoutes } from "./post-acceptance-routes.js";
import type { AdminExpressApplication, AdminRouteOptions } from "./admin-route-http.js";
import { registerAdminPublicationRoutes } from "./publication-routes.js";
import { registerAdminQuoteRoutes } from "./quote-routes.js";
import { registerAdminQuoteImageRoutes } from "./quote-image-routes.js";
import { registerAdminCatalogRoutes } from "./catalog-routes.js";
import { registerAdminCatalogImageRoutes } from "./catalog-image-routes.js";
import { registerAdminPixabayRoutes } from "./pixabay-routes.js";
import { registerAdminPlaceRoutes } from "./place-routes.js";
import { registerAdminShareLinkRoutes } from "./share-link-routes.js";
import { registerAdminTripRoutes } from "./trip-routes.js";

export type { AdminExpressApplication, AdminRouteOptions } from "./admin-route-http.js";

/** Route registration order is part of the HTTP contract: keep it identical to the pre-split order. */
export const registerAdminRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  registerAdminTripRoutes(application, options);
  registerAdminItineraryRoutes(application, options);
  registerAdminPublicationRoutes(application, options);
  registerAdminShareLinkRoutes(application, options);
  registerAdminLeadRoutes(application, options);
  registerAdminCrmRoutes(application, options);
  registerAdminQuoteRoutes(application, options);
  registerAdminQuoteImageRoutes(application, options);
  registerAdminCatalogRoutes(application, options);
  registerAdminCatalogImageRoutes(application, options);
  registerAdminPixabayRoutes(application, options);
  registerAdminPlaceRoutes(application, options);
  registerAdminPipelineRoutes(application, options);
  registerAdminAgencyRoutes(application, options);
  registerAdminFormRoutes(application, options);
  registerAdminPostAcceptanceRoutes(application, options);
  registerAdminDocumentRoutes(application, options);
};
