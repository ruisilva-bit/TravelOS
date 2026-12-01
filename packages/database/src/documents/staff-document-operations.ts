import {
  createStaffDocumentOperations,
  type DocumentFileStore,
  type ReadyMessageRepository,
  type StaffDocumentOperations,
  type StaffSessionResolver,
} from "@travelos/backend-core";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createShareTokenCrypto } from "../share-links/share-token-crypto.js";
import { createStaffAccessRepository } from "../staff-access/staff-access-repository.js";
import { createUuidV7 } from "../uuidv7.js";
import { createPostgresStaffDocumentRepository } from "./staff-document-repository.js";

export interface PostgresStaffDocumentOperationsOptions {
  readonly sessionResolver: StaffSessionResolver;
  /** Null: the document key is missing, so reads and uploads answer DOCUMENTS_UNAVAILABLE. */
  readonly fileStore: DocumentFileStore | null;
  /** Website origin when the gateway is on and usable; trip documents are served only there. */
  readonly gatewayPublicBaseUrl: string | null;
  readonly readyMessages: ReadyMessageRepository;
  readonly nowEpochMs?: () => number;
}

/** Composes the authorized staff document boundary (traveller documents and trip documentation). */
export const createPostgresStaffDocumentOperations = (
  persistence: PostgresPersistence<Record<string, never>>,
  options: PostgresStaffDocumentOperationsOptions,
): StaffDocumentOperations =>
  createStaffDocumentOperations({
    repository: createPostgresStaffDocumentRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
    sessionResolver: options.sessionResolver,
    ...(options.nowEpochMs === undefined ? {} : { nowEpochMs: options.nowEpochMs }),
    fileStore: options.fileStore,
    crypto: createShareTokenCrypto(),
    newId: () => createUuidV7(),
    gatewayPublicBaseUrl: options.gatewayPublicBaseUrl,
    readyMessages: options.readyMessages,
  });
