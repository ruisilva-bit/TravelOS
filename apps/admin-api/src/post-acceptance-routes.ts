import { asOpaqueId, type StaffReadyMessageOperations } from "@travelos/backend-core";
import { AdminReadyMessageV1ResponseSchema } from "@travelos/contracts/admin";

import {
  badRequest,
  idFrom,
  runHandler,
  send,
  surfaceRejectionStatus,
  type AdminExpressApplication,
  type AdminRouteOptions,
} from "./admin-route-http.js";
import { headersFor } from "./request-boundary.js";

/** Ready-to-send messages (POST: each call mints a customer link, so the canonical Origin is required) for a Lead: after acceptance (payment and traveller data) and for the trip documents. */
export const registerAdminPostAcceptanceRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const operations: StaffReadyMessageOperations | undefined = options.readyMessageOperations;
  if (operations === undefined) return;

  application.post("/api/admin/leads/:leadId/messages/acceptance", (request, response, next) => {
    runHandler(
      async () => {
        const rejection = surfaceRejectionStatus(request, options.policy, true);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const leadId = idFrom(request.params?.leadId);
        if (leadId === null) {
          badRequest(response);
          return;
        }
        const message = await operations.acceptanceMessage(
          headersFor(request).get("cookie"),
          asOpaqueId(leadId),
        );
        send(response, 200, AdminReadyMessageV1ResponseSchema.parse(message));
      },
      response,
      next,
    );
  });

  application.post("/api/admin/leads/:leadId/messages/trip-docs", (request, response, next) => {
    runHandler(
      async () => {
        const rejection = surfaceRejectionStatus(request, options.policy, true);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const leadId = idFrom(request.params?.leadId);
        if (leadId === null) {
          badRequest(response);
          return;
        }
        const message = await operations.tripDocsMessage(
          headersFor(request).get("cookie"),
          asOpaqueId(leadId),
        );
        send(response, 200, AdminReadyMessageV1ResponseSchema.parse(message));
      },
      response,
      next,
    );
  });
};
