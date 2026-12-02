import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { LeadNotFoundError } from "../../sales/application/staff-lead-operations.js";
import { acceptedAmountsFromSnapshot } from "../domain/accepted-quote-amounts.js";
import {
  messageForAcceptance,
  messageForTripDocs,
  type ReadyMessage,
  type ReadyMessageAgency,
  type ReadyMessageContact,
} from "../domain/ready-messages.js";

/**
 * Fixed policy per message. Both show the quote, the customer and the agency's payment details. Preparing the
 * acceptance message also mints a fresh customer link for the accepted quote, so it needs quote.send; the
 * trip documents message mints a link to the published documents, so it needs trip.publish.
 */
export const ACCEPTANCE_MESSAGE_PERMISSIONS = Object.freeze([
  "agency.view",
  "customer.view",
  "quote.view",
  "quote.send",
] as const satisfies readonly StaffPermissionId[]);
export const TRIP_DOCS_MESSAGE_PERMISSIONS = Object.freeze([
  "agency.view",
  "customer.view",
  "quote.view",
  "trip.view",
  "trip.publish",
] as const satisfies readonly StaffPermissionId[]);

/** The Lead's data the messages need, as read inside the caller's permissions. */
export interface ReadyMessageSource {
  readonly agency: ReadyMessageAgency;
  readonly customerFirstName: string | null;
  readonly customer: ReadyMessageContact;
  /** Frozen snapshot of the latest accepted version, or null when no quote of the Lead was accepted. */
  readonly acceptedSnapshot: unknown | null;
}

export interface ReadyMessageRepository {
  /** Null when the Lead does not exist in the Agency. `permissions` is the exact set the caller was checked for. */
  readSource(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
    permissions: readonly StaffPermissionId[],
  ): Promise<ReadyMessageSource | null>;
  /**
   * Mints a fresh customer link for the Lead's accepted quote and returns its URL (the website page when the
   * gateway is on, else the LAN page). Raw tokens are never stored, so a new link is minted on every call; the
   * earlier links stay valid (a quote may have several active links). Null when no quote of the Lead is accepted.
   */
  mintAcceptanceLink(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string | null>;
  /**
   * Mints a fresh link to the trip documents already published for the Lead's trip and returns its URL; null
   * while nothing is published (no active link) or the Lead has no trip.
   */
  readTripDocsUrl(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string | null>;
}

export interface StaffReadyMessageOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: ReadyMessageRepository;
}

/** A message cannot be prepared yet; the code is what the API returns with 409. */
export class ReadyMessageConflictError extends Error {
  constructor(readonly code: "NO_ACCEPTED_QUOTE" | "TRIP_DOCS_NOT_PUBLISHED" | "TOO_MANY_LINKS") {
    super(code);
    this.name = "ReadyMessageConflictError";
  }
}

export interface StaffReadyMessageOperations {
  acceptanceMessage(cookieHeader: unknown, leadId: OpaqueId): Promise<ReadyMessage>;
  tripDocsMessage(cookieHeader: unknown, leadId: OpaqueId): Promise<ReadyMessage>;
}

export const createStaffReadyMessageOperations = (
  dependencies: StaffReadyMessageOperationsDependencies,
): StaffReadyMessageOperations => {
  const { repository } = dependencies;

  const sourceOf = async (
    cookieHeader: unknown,
    leadId: OpaqueId,
    permissions: readonly StaffPermissionId[],
  ) => {
    const authorization = await authorizeOperation(dependencies, cookieHeader, null, permissions);
    const agencyId = asOpaqueId(authorization.session.agencyId);
    const source = await repository.readSource(agencyId, leadId, authorization, permissions);
    if (source === null) throw new LeadNotFoundError();
    return { agencyId, authorization, source };
  };

  return {
    async acceptanceMessage(cookieHeader, leadId) {
      const { agencyId, authorization, source } = await sourceOf(
        cookieHeader,
        leadId,
        ACCEPTANCE_MESSAGE_PERMISSIONS,
      );
      if (source.acceptedSnapshot === null)
        throw new ReadyMessageConflictError("NO_ACCEPTED_QUOTE");
      const amounts = acceptedAmountsFromSnapshot(source.acceptedSnapshot);
      if (amounts === null) throw new Error("Accepted quote snapshot is not readable");
      const link = await repository.mintAcceptanceLink(agencyId, leadId, authorization);
      return messageForAcceptance({
        agency: source.agency,
        customerFirstName: source.customerFirstName,
        customer: source.customer,
        quote: amounts,
        travellerDataUrl: link,
      });
    },

    async tripDocsMessage(cookieHeader, leadId) {
      const { agencyId, authorization, source } = await sourceOf(
        cookieHeader,
        leadId,
        TRIP_DOCS_MESSAGE_PERMISSIONS,
      );
      const docsUrl = await repository.readTripDocsUrl(agencyId, leadId, authorization);
      if (docsUrl === null) throw new ReadyMessageConflictError("TRIP_DOCS_NOT_PUBLISHED");
      return messageForTripDocs({
        agency: source.agency,
        customerFirstName: source.customerFirstName,
        customer: source.customer,
        docsUrl,
      });
    },
  };
};
