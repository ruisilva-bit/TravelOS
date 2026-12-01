import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import { LeadNotFoundError } from "../../sales/application/staff-lead-operations.js";
import { acceptedAmountsFromSnapshot } from "../domain/accepted-quote-amounts.js";
import {
  messageForAcceptance,
  messageForTripDocs,
  type ReadyMessage,
  type ReadyMessageAgency,
  type ReadyMessageContact,
} from "../domain/ready-messages.js";

/** Fixed policy: reading the messages shows the quote, the customer and the agency's payment details. */
export const READY_MESSAGE_PERMISSIONS = Object.freeze([
  "agency.view",
  "customer.view",
  "quote.view",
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
  /** Null when the Lead does not exist in the Agency. */
  readSource(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<ReadyMessageSource | null>;
  /**
   * The published trip documents link for the Lead, or null while none is published. Publication
   * (TRIP_DOCS_PUBLISHED) arrives with Task 10b.
   */
  readTripDocsUrl(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string | null>;
}

export interface StaffReadyMessageOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: ReadyMessageRepository;
  /**
   * Origin prefixes a customer link may start with (`<origin>/v/` or `<origin>/p/#`). The link is echoed into
   * the text only when it starts with one of these and carries a well-formed token.
   */
  readonly customerLinkPrefixes: readonly string[];
}

/** A message cannot be prepared yet; the code is what the API returns with 409. */
export class ReadyMessageConflictError extends Error {
  constructor(readonly code: "NO_ACCEPTED_QUOTE" | "TRIP_DOCS_NOT_PUBLISHED") {
    super(code);
    this.name = "ReadyMessageConflictError";
  }
}

export interface StaffReadyMessageOperations {
  acceptanceMessage(
    cookieHeader: unknown,
    leadId: OpaqueId,
    travellerDataUrl: string | null,
  ): Promise<ReadyMessage>;
  tripDocsMessage(cookieHeader: unknown, leadId: OpaqueId): Promise<ReadyMessage>;
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,200}$/u;

const validatedTravellerLink = (
  value: string | null,
  prefixes: readonly string[],
): string | null => {
  if (value === null) return null;
  const prefix = prefixes.find((candidate) => value.startsWith(candidate));
  if (prefix === undefined || !TOKEN_SHAPE.test(value.slice(prefix.length))) {
    throw new InputValidationError("Traveller data link is invalid");
  }
  return value;
};

export const createStaffReadyMessageOperations = (
  dependencies: StaffReadyMessageOperationsDependencies,
): StaffReadyMessageOperations => {
  const { repository } = dependencies;

  const sourceOf = async (cookieHeader: unknown, leadId: OpaqueId) => {
    const authorization = await authorizeOperation(
      dependencies,
      cookieHeader,
      null,
      READY_MESSAGE_PERMISSIONS,
    );
    const agencyId = asOpaqueId(authorization.session.agencyId);
    const source = await repository.readSource(agencyId, leadId, authorization);
    if (source === null) throw new LeadNotFoundError();
    return { agencyId, authorization, source };
  };

  return {
    async acceptanceMessage(cookieHeader, leadId, travellerDataUrl) {
      const { source } = await sourceOf(cookieHeader, leadId);
      const link = validatedTravellerLink(travellerDataUrl, dependencies.customerLinkPrefixes);
      if (source.acceptedSnapshot === null)
        throw new ReadyMessageConflictError("NO_ACCEPTED_QUOTE");
      const amounts = acceptedAmountsFromSnapshot(source.acceptedSnapshot);
      if (amounts === null) throw new Error("Accepted quote snapshot is not readable");
      return messageForAcceptance({
        agency: source.agency,
        customerFirstName: source.customerFirstName,
        customer: source.customer,
        quote: amounts,
        travellerDataUrl: link,
      });
    },

    async tripDocsMessage(cookieHeader, leadId) {
      const { agencyId, authorization, source } = await sourceOf(cookieHeader, leadId);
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
