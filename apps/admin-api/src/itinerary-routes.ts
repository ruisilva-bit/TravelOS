import { asOpaqueId, type Reservation } from "@travelos/backend-core";
import {
  AdminAccommodationUpdateRequestSchema,
  AdminReservationConfirmRequestSchema,
  AdminReservationResponseSchema,
  AdminReservationUnconfirmRequestSchema,
  AdminSupplierCostNoteUpdateRequestSchema,
} from "@travelos/contracts/admin";

import { mapSlice } from "./trip-slice-mapper.js";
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

const reservationResponse = (reservation: Reservation) =>
  AdminReservationResponseSchema.parse({
    id: reservation.id,
    agencyId: reservation.agencyId,
    tripId: reservation.tripId,
    supplierName: reservation.supplierName,
    supplierReference: reservation.supplierReference,
    customerBookingReference: reservation.customerBookingReference,
    state: reservation.state,
    lockVersion: reservation.lockVersion.toString(),
  });

export const registerAdminItineraryRoutes = (
  application: AdminExpressApplication,
  options: AdminRouteOptions,
): void => {
  application.patch("/api/admin/itinerary/accommodations/:itemId", (request, response, next) => {
    runHandler(
      async () => {
        const parsed = AdminAccommodationUpdateRequestSchema.safeParse(request.body);
        const itemId = idFrom(request.params?.itemId);
        if (!parsed.success || itemId === null || parsed.data.itemId !== itemId) {
          badRequest(response);
          return;
        }
        const rejection = surfaceRejectionStatus(request, options.policy, true);
        if (rejection !== null) {
          response.status(rejection).end();
          return;
        }
        const slice = await options.tripOperations.updateAccommodation(
          headersFor(request).get("cookie"),
          {
            agencyId: asOpaqueId(parsed.data.agencyId),
            tripId: asOpaqueId(parsed.data.tripId),
            itemId,
            expectedLockVersion: BigInt(parsed.data.expectedLockVersion),
            title: parsed.data.title,
            description: parsed.data.description,
          },
        );
        send(response, 200, mapSlice(slice));
      },
      response,
      next,
    );
  });

  application.patch(
    "/api/admin/reservations/:reservationId/internal-note",
    (request, response, next) => {
      runHandler(
        async () => {
          const parsed = AdminSupplierCostNoteUpdateRequestSchema.safeParse(request.body);
          const reservationId = idFrom(request.params?.reservationId);
          if (
            !parsed.success ||
            reservationId === null ||
            parsed.data.reservationId !== reservationId
          ) {
            badRequest(response);
            return;
          }
          const rejection = surfaceRejectionStatus(request, options.policy, true);
          if (rejection !== null) {
            response.status(rejection).end();
            return;
          }
          const slice = await options.tripOperations.updateInternalSupplierNote(
            headersFor(request).get("cookie"),
            {
              agencyId: asOpaqueId(parsed.data.agencyId),
              tripId: asOpaqueId(parsed.data.tripId),
              reservationId,
              expectedLockVersion: BigInt(parsed.data.expectedLockVersion),
              internalNote: parsed.data.internalNote,
            },
          );
          send(response, 200, mapSlice(slice));
        },
        response,
        next,
      );
    },
  );
  // Reservation confirmation: the supplier reference (localizador) goes with CONFIRMED; unconfirming returns
  // the reservation to PROVISIONAL. Both need trip editing; the Lead's stage follows in the same transaction.
  application.post(
    "/api/admin/trips/:tripId/reservations/:reservationId/confirm",
    (request, response, next) => {
      runHandler(
        async () => {
          const tripId = idFrom(request.params?.tripId);
          const reservationId = idFrom(request.params?.reservationId);
          const parsed = AdminReservationConfirmRequestSchema.safeParse(request.body);
          if (!parsed.success || tripId === null || reservationId === null) {
            badRequest(response);
            return;
          }
          const rejection = surfaceRejectionStatus(request, options.policy, true);
          if (rejection !== null) {
            response.status(rejection).end();
            return;
          }
          const reservation = await options.tripOperations.confirmReservation(
            headersFor(request).get("cookie"),
            {
              tripId,
              reservationId,
              expectedLockVersion: BigInt(parsed.data.expectedLockVersion),
              supplierReference: parsed.data.supplierReference,
            },
          );
          send(response, 200, reservationResponse(reservation));
        },
        response,
        next,
      );
    },
  );

  application.post(
    "/api/admin/trips/:tripId/reservations/:reservationId/unconfirm",
    (request, response, next) => {
      runHandler(
        async () => {
          const tripId = idFrom(request.params?.tripId);
          const reservationId = idFrom(request.params?.reservationId);
          const parsed = AdminReservationUnconfirmRequestSchema.safeParse(request.body);
          if (!parsed.success || tripId === null || reservationId === null) {
            badRequest(response);
            return;
          }
          const rejection = surfaceRejectionStatus(request, options.policy, true);
          if (rejection !== null) {
            response.status(rejection).end();
            return;
          }
          const reservation = await options.tripOperations.unconfirmReservation(
            headersFor(request).get("cookie"),
            {
              tripId,
              reservationId,
              expectedLockVersion: BigInt(parsed.data.expectedLockVersion),
            },
          );
          send(response, 200, reservationResponse(reservation));
        },
        response,
        next,
      );
    },
  );
};
