// Staff operations on documents: traveller identity documents (read and download, sensitive) and the trip
// documentation (vouchers and tickets uploaded by staff, then published to the customer). Files are always
// stored encrypted; the repository holds the metadata. Permissions are checked here and again by the
// persistence adapter, with the same fixed sets.

import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  generateShareToken,
  type ShareTokenCryptoPort,
} from "../../share-links/domain/share-token.js";
import {
  StaffAuthorizationError,
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import {
  messageForTripDocs,
  type ReadyMessage,
} from "../../post-acceptance/domain/ready-messages.js";
import {
  TRIP_DOCS_MESSAGE_PERMISSIONS,
  type ReadyMessageRepository,
} from "../../post-acceptance/application/staff-ready-messages.js";
import {
  DocumentStoreUnavailableError,
  TRIP_DOCUMENT_MIMES,
  checkDocumentBytes,
  sanitizeDocumentFilename,
  type DocumentFileStore,
  type DocumentRejection,
  type StoredDocumentFile,
} from "../domain/document-file.js";

export const TRIP_DOCUMENTS_MAX_PER_TRIP = 20;

/** Fixed policy per operation; the persistence adapter enforces the same sets. */
export const DOCUMENT_PERMISSION_REQUIREMENTS = Object.freeze({
  TRAVELLERS_READ: Object.freeze([
    "sales.view",
    "traveller.view_sensitive",
  ] as const satisfies readonly StaffPermissionId[]),
  TRIP_READ: Object.freeze(["trip.view"] as const satisfies readonly StaffPermissionId[]),
  TRIP_WRITE: Object.freeze([
    "trip.view",
    "trip.edit",
  ] as const satisfies readonly StaffPermissionId[]),
  TRIP_PUBLISH: Object.freeze([
    "trip.view",
    "trip.publish",
  ] as const satisfies readonly StaffPermissionId[]),
});

export interface DocumentMeta {
  readonly id: OpaqueId;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly uploadedAt: string;
}

export interface TravellerView {
  readonly index: number;
  readonly personId: OpaqueId;
  readonly givenName: string;
  readonly familyName: string;
  readonly birthDate: string | null;
  readonly nationality: string | null;
  readonly documentType: string | null;
  readonly documentNumber: string | null;
  readonly documentExpiry: string | null;
  /** All required fields present and at least one document stored. */
  readonly complete: boolean;
  readonly documents: readonly DocumentMeta[];
}

export interface LeadTravellers {
  /** Travellers the accepted proposal (or the Lead) says to expect. */
  readonly expected: number;
  /** True when every expected traveller is complete (the rule that lets READY_FOR_BOOKING fire). */
  readonly complete: boolean;
  /** Data the customer sent through the link that the rules refused (kept on the website, to be retried). */
  readonly rejectedSubmissions: number;
  readonly travellers: readonly TravellerView[];
}

export type StoredDocument = DocumentMeta & { readonly file: StoredDocumentFile };

export interface TripDocumentListing {
  readonly documents: readonly DocumentMeta[];
  /** Links to the published page that are neither revoked nor expired. */
  readonly activeLinks: number;
}

export interface NewTripDocument {
  readonly id: string;
  readonly filename: string;
  readonly mime: string;
  readonly file: StoredDocumentFile;
}

export interface TripDocsPublication {
  readonly tripId: OpaqueId;
  readonly expiresAt: string;
  /** The Lead the trip came from; null for a trip without a quote. */
  readonly leadId: OpaqueId | null;
}

export interface StaffDocumentRepository {
  /** Null when the Lead does not exist. */
  readLeadTravellers(
    agencyId: OpaqueId,
    leadId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<LeadTravellers | null>;
  readPersonDocument(
    agencyId: OpaqueId,
    documentId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<StoredDocument | null>;
  listTripDocuments(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<TripDocumentListing | null>;
  /** Null when the trip does not exist. Throws TripDocumentError("TOO_MANY_DOCUMENTS") past the limit. */
  addTripDocument(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    document: NewTripDocument,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<DocumentMeta | null>;
  readTripDocument(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    documentId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<StoredDocument | null>;
  /** Deletes the row and returns the file to remove; null when not found. */
  removeTripDocument(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    documentId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<StoredDocumentFile | null>;
  /**
   * Inserts a link (hash only), queues the push, and fires TRIP_DOCS_PUBLISHED for the Lead. Null when the trip
   * does not exist. Throws TripDocumentError("NO_DOCUMENTS") when the trip has no document.
   */
  publishTripDocuments(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    tokenHash: Uint8Array,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<TripDocsPublication | null>;
  /** Revokes every active link of the trip (the website pages are then removed). Null when no such trip. */
  unpublishTripDocuments(
    agencyId: OpaqueId,
    tripId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<{ readonly revoked: number } | null>;
}

export type TripDocumentErrorCode =
  "NO_DOCUMENTS" | "GATEWAY_REQUIRED" | "TOO_MANY_DOCUMENTS" | "TOO_MANY_LINKS" | "INVALID_FILE";

/** A trip documentation request that cannot be done in the current state; the code is the API answer. */
export class TripDocumentError extends Error {
  constructor(
    readonly code: TripDocumentErrorCode,
    readonly reason: DocumentRejection | "FILENAME" | null = null,
  ) {
    super(code);
    this.name = "TripDocumentError";
  }
}

export interface DownloadedDocument {
  readonly filename: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface TripDocsPublishResult {
  /** The customer link, shown only here (and in a freshly minted message later). */
  readonly url: string;
  readonly expiresAt: string;
  /** The ready-to-send message, or null when the caller may not read the Lead's contact data. */
  readonly message: ReadyMessage | null;
}

export interface StaffDocumentOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: StaffDocumentRepository;
  /** Null when the document key is missing: reads and uploads answer DOCUMENTS_UNAVAILABLE. */
  readonly fileStore: DocumentFileStore | null;
  readonly crypto: ShareTokenCryptoPort;
  readonly newId: () => string;
  /** Website origin when the gateway is on; trip documents are served only there. */
  readonly gatewayPublicBaseUrl: string | null;
  /** For the message that comes with a publication. */
  readonly readyMessages: ReadyMessageRepository;
}

export interface StaffDocumentOperations {
  readLeadTravellers(cookieHeader: unknown, leadId: OpaqueId): Promise<LeadTravellers | null>;
  downloadPersonDocument(
    cookieHeader: unknown,
    documentId: OpaqueId,
  ): Promise<DownloadedDocument | null>;
  listTripDocuments(cookieHeader: unknown, tripId: OpaqueId): Promise<TripDocumentListing | null>;
  uploadTripDocument(
    cookieHeader: unknown,
    tripId: OpaqueId,
    input: { readonly filename: string; readonly mime: string | null; readonly bytes: Uint8Array },
  ): Promise<DocumentMeta | null>;
  downloadTripDocument(
    cookieHeader: unknown,
    tripId: OpaqueId,
    documentId: OpaqueId,
  ): Promise<DownloadedDocument | null>;
  deleteTripDocument(
    cookieHeader: unknown,
    tripId: OpaqueId,
    documentId: OpaqueId,
  ): Promise<boolean>;
  publishTripDocuments(
    cookieHeader: unknown,
    tripId: OpaqueId,
  ): Promise<TripDocsPublishResult | null>;
  unpublishTripDocuments(
    cookieHeader: unknown,
    tripId: OpaqueId,
  ): Promise<{ readonly revoked: number } | null>;
}

export const createStaffDocumentOperations = (
  dependencies: StaffDocumentOperationsDependencies,
): StaffDocumentOperations => {
  const { repository } = dependencies;
  const requireStore = (): DocumentFileStore => {
    if (dependencies.fileStore === null) throw new DocumentStoreUnavailableError();
    return dependencies.fileStore;
  };
  const authorize = async (
    cookieHeader: unknown,
    permissions: readonly StaffPermissionId[],
  ): Promise<{ agencyId: OpaqueId; authorization: StaffAuthorizationOperationProof }> => {
    const authorization = await authorizeOperation(dependencies, cookieHeader, null, permissions);
    return { agencyId: asOpaqueId(authorization.session.agencyId), authorization };
  };
  const download = async (stored: StoredDocument | null): Promise<DownloadedDocument | null> => {
    if (stored === null) return null;
    // Decrypts and verifies the SHA-256; a changed or damaged file throws DocumentIntegrityError.
    const bytes = await requireStore().read(stored.file);
    return { filename: stored.filename, mime: stored.mime, bytes };
  };

  return {
    async readLeadTravellers(cookieHeader, leadId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRAVELLERS_READ,
      );
      return repository.readLeadTravellers(agencyId, leadId, authorization);
    },

    async downloadPersonDocument(cookieHeader, documentId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRAVELLERS_READ,
      );
      return download(await repository.readPersonDocument(agencyId, documentId, authorization));
    },

    async listTripDocuments(cookieHeader, tripId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_READ,
      );
      return repository.listTripDocuments(agencyId, tripId, authorization);
    },

    async uploadTripDocument(cookieHeader, tripId, input) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_WRITE,
      );
      const store = requireStore();
      const checked = checkDocumentBytes(input.bytes, input.mime, TRIP_DOCUMENT_MIMES);
      if (!checked.ok) throw new TripDocumentError("INVALID_FILE", checked.reason);
      const filename = sanitizeDocumentFilename(input.filename);
      if (filename === null) throw new TripDocumentError("INVALID_FILE", "FILENAME");
      const id = dependencies.newId();
      const file = await store.put(id, input.bytes);
      try {
        const created = await repository.addTripDocument(
          agencyId,
          tripId,
          { id, filename, mime: checked.mime, file },
          authorization,
        );
        if (created === null) await store.remove(file.storagePath);
        return created;
      } catch (error) {
        await store.remove(file.storagePath).catch(() => undefined);
        throw error;
      }
    },

    async downloadTripDocument(cookieHeader, tripId, documentId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_READ,
      );
      return download(
        await repository.readTripDocument(agencyId, tripId, documentId, authorization),
      );
    },

    async deleteTripDocument(cookieHeader, tripId, documentId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_WRITE,
      );
      const removed = await repository.removeTripDocument(
        agencyId,
        tripId,
        documentId,
        authorization,
      );
      if (removed === null) return false;
      // The row is gone and committed; the file is removed after. A file left behind is harmless (encrypted).
      await dependencies.fileStore?.remove(removed.storagePath).catch(() => undefined);
      return true;
    },

    async publishTripDocuments(cookieHeader, tripId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_PUBLISH,
      );
      const base = dependencies.gatewayPublicBaseUrl;
      if (base === null) throw new TripDocumentError("GATEWAY_REQUIRED");
      const generated = generateShareToken(dependencies.crypto);
      const published = await repository.publishTripDocuments(
        agencyId,
        tripId,
        generated.tokenHash,
        authorization,
      );
      if (published === null) return null;
      const url = `${base}/p/#${generated.token}`;
      return {
        url,
        expiresAt: published.expiresAt,
        message: await messageFor(dependencies, cookieHeader, agencyId, published.leadId, url),
      };
    },

    async unpublishTripDocuments(cookieHeader, tripId) {
      const { agencyId, authorization } = await authorize(
        cookieHeader,
        DOCUMENT_PERMISSION_REQUIREMENTS.TRIP_PUBLISH,
      );
      return repository.unpublishTripDocuments(agencyId, tripId, authorization);
    },
  };
};

/** The ready message that goes with a fresh link; null when the caller may not read the contact data. */
const messageFor = async (
  dependencies: StaffDocumentOperationsDependencies,
  cookieHeader: unknown,
  agencyId: OpaqueId,
  leadId: OpaqueId | null,
  docsUrl: string,
): Promise<ReadyMessage | null> => {
  if (leadId === null) return null;
  try {
    const authorization = await authorizeOperation(
      dependencies,
      cookieHeader,
      null,
      TRIP_DOCS_MESSAGE_PERMISSIONS,
    );
    const source = await dependencies.readyMessages.readSource(
      agencyId,
      leadId,
      authorization,
      TRIP_DOCS_MESSAGE_PERMISSIONS,
    );
    if (source === null) return null;
    return messageForTripDocs({
      agency: source.agency,
      customerFirstName: source.customerFirstName,
      customer: source.customer,
      docsUrl,
    });
  } catch (error) {
    if (error instanceof StaffAuthorizationError) return null;
    throw error;
  }
};
