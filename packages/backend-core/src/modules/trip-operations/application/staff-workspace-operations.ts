import {
  StaffAuthorizationError,
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "./staff-trip-operations.js";
import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import type { AccommodationItem, FlightItem, Trip } from "../domain/trip-slice.js";
import { InputValidationError } from "./trip-slice.js";

const WORKSPACE_READ_PERMISSIONS = Object.freeze([
  "trip.view",
] as const satisfies readonly StaffPermissionId[]);

const RESERVATION_READ_PERMISSIONS = Object.freeze([
  "trip.view",
  "reservation.view",
] as const satisfies readonly StaffPermissionId[]);

export interface TripWorkspacePage {
  readonly items: readonly Trip[];
  readonly nextCursor: OpaqueId | null;
}

/** A supplier reservation of the trip, as the workspace shows it (staff only, never customer-facing). */
export interface TripWorkspaceReservation {
  readonly id: OpaqueId;
  readonly state: "PROVISIONAL" | "HELD" | "CONFIRMED" | "USED" | "CANCELLED" | "FAILED";
  readonly supplierName: string;
  readonly supplierReference: string;
  readonly lockVersion: bigint;
}

export interface TripWorkspace {
  readonly trip: Trip;
  /** Present only when the session also has reservation.view. */
  readonly reservations?: readonly TripWorkspaceReservation[];
  readonly flights: readonly FlightItem[];
  readonly accommodations: readonly AccommodationItem[];
}

export interface StaffTripWorkspaceReadRepository {
  listTrips(
    agencyId: OpaqueId,
    limit: number,
    cursor: OpaqueId | null,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<TripWorkspacePage>;
  readTripWorkspace(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<TripWorkspace | null>;
  /** The trip's reservations; `authorization` carries exactly trip.view and reservation.view. */
  readTripReservations(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly TripWorkspaceReservation[]>;
}

export interface StaffTripWorkspaceOperations {
  listTrips(
    cookieHeader: unknown,
    query: { readonly limit: number; readonly cursor: OpaqueId | null },
  ): Promise<TripWorkspacePage>;
  readTripWorkspace(cookieHeader: unknown, tripId: OpaqueId): Promise<TripWorkspace | null>;
}

export interface StaffTripWorkspaceOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: StaffTripWorkspaceReadRepository;
}

export const createStaffTripWorkspaceOperations = (
  dependencies: StaffTripWorkspaceOperationsDependencies,
): StaffTripWorkspaceOperations => {
  const operations: StaffTripWorkspaceOperations = {
    async listTrips(cookieHeader, query) {
      if (!Number.isSafeInteger(query.limit) || query.limit < 1 || query.limit > 50) {
        throw new InputValidationError("Trip workspace list limit is invalid");
      }
      const cursor = query.cursor === null ? null : asOpaqueId(query.cursor);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        WORKSPACE_READ_PERMISSIONS,
      );
      return dependencies.repository.listTrips(
        asOpaqueId(authorization.session.agencyId),
        query.limit,
        cursor,
        authorization,
      );
    },

    async readTripWorkspace(cookieHeader, tripId) {
      const normalizedTripId = asOpaqueId(tripId);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        WORKSPACE_READ_PERMISSIONS,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      const workspace = await dependencies.repository.readTripWorkspace(
        agencyId,
        normalizedTripId,
        authorization,
      );
      if (workspace === null) return null;
      // Supplier names and references need reservation.view as well; without it the field is absent.
      let reservationAuthorization: StaffAuthorizationOperationProof;
      try {
        reservationAuthorization = await authorizeOperation(
          dependencies,
          cookieHeader,
          null,
          RESERVATION_READ_PERMISSIONS,
        );
      } catch (error) {
        if (error instanceof StaffAuthorizationError) return workspace;
        throw error;
      }
      return {
        ...workspace,
        reservations: await dependencies.repository.readTripReservations(
          agencyId,
          normalizedTripId,
          reservationAuthorization,
        ),
      };
    },
  };
  return Object.freeze(operations);
};
