import type { AgencyProfile, StaffAgencyProfileOperations } from "@travelos/backend-core";
import {
  AdminAgencyProfileV1ResponseSchema,
  AdminAgencyProfileV1UpdateRequestSchema,
  AdminGatewayRetryV1ResponseSchema,
  AdminGatewayStatusV1ResponseSchema,
} from "@travelos/contracts/admin";

import {
  badRequest,
  runHandler,
  send,
  surfaceRejectionStatus,
  type AdminExpressApplication,
  type AdminRouteOptions,
} from "./admin-route-http.js";
import { headersFor } from "./request-boundary.js";

const mapProfile = (profile: AgencyProfile) =>
  AdminAgencyProfileV1ResponseSchema.parse({
    agencyId: profile.agencyId,
    displayName: profile.displayName,
    email: profile.email,
    phone: profile.phone,
    website: profile.website,
    iban: profile.iban,
    paymentInstructions: profile.paymentInstructions,
    lockVersion: profile.lockVersion.toString(),
  });

export const registerAdminAgencyRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  const gatewayStatusOperations = options.gatewayStatusOperations;
  if (gatewayStatusOperations !== undefined) {
    application.get("/api/admin/gateway/status", (request, response, next) => {
      runHandler(
        async () => {
          const rejection = surfaceRejectionStatus(request, options.policy, false);
          if (rejection !== null) {
            response.status(rejection).end();
            return;
          }
          const status = await gatewayStatusOperations.getStatus(headersFor(request).get("cookie"));
          send(response, 200, AdminGatewayStatusV1ResponseSchema.parse(status));
        },
        response,
        next,
      );
    });
  }
  if (gatewayStatusOperations !== undefined) {
    // Puts every dead letter back to work. A state change, so it needs the canonical Origin like the other writes.
    application.post("/api/admin/gateway/dead-letters/retry", (request, response, next) => {
      runHandler(
        async () => {
          const rejection = surfaceRejectionStatus(request, options.policy, true);
          if (rejection !== null) {
            response.status(rejection).end();
            return;
          }
          const result = await gatewayStatusOperations.retryDeadLetters(
            headersFor(request).get("cookie"),
          );
          send(response, 200, AdminGatewayRetryV1ResponseSchema.parse(result));
        },
        response,
        next,
      );
    });
  }
  if (options.agencyProfileOperations === undefined) return;
  const agencyProfileOperations: StaffAgencyProfileOperations = options.agencyProfileOperations;

  application.get("/api/admin/agency/profile", (request, response, next) => {
    runHandler(
      async () => {
        const rejection = surfaceRejectionStatus(request, options.policy, false);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const profile = await agencyProfileOperations.getProfile(headersFor(request).get("cookie"));
        send(response, 200, mapProfile(profile));
      },
      response,
      next,
    );
  });

  application.patch("/api/admin/agency/profile", (request, response, next) => {
    runHandler(
      async () => {
        const parsed = AdminAgencyProfileV1UpdateRequestSchema.safeParse(request.body);
        if (!parsed.success) {
          badRequest(response);
          return;
        }
        const rejection = surfaceRejectionStatus(request, options.policy, true);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const { expectedLockVersion, ...profile } = parsed.data;
        const updated = await agencyProfileOperations.updateProfile(
          headersFor(request).get("cookie"),
          { expectedLockVersion: BigInt(expectedLockVersion), profile },
        );
        send(response, 200, mapProfile(updated));
      },
      response,
      next,
    );
  });
};
