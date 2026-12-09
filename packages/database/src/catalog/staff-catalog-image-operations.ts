import {
  createStaffCatalogImageOperations,
  type DocumentFileStore,
  type StaffCatalogImageOperations,
  type StaffCatalogImageOperationsDependencies,
} from "@travelos/backend-core";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createStaffAccessRepository } from "../staff-access/staff-access-repository.js";
import { createUuidV7 } from "../uuidv7.js";
import { createPostgresCatalogImageRepository } from "./catalog-image-repository.js";

export type PostgresStaffCatalogImageOptions = Pick<
  StaffCatalogImageOperationsDependencies,
  "sessionResolver" | "nowEpochMs" | "commons" | "pixabay"
> & { readonly fileStore: DocumentFileStore | null };

/** Authorized catalog-picture use cases over the PostgreSQL adapter (files go through the encrypted store). */
export const createPostgresStaffCatalogImageOperations = (
  persistence: PostgresPersistence<Record<string, never>>,
  options: PostgresStaffCatalogImageOptions,
): StaffCatalogImageOperations =>
  createStaffCatalogImageOperations({
    repository: createPostgresCatalogImageRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
    sessionResolver: options.sessionResolver,
    ...(options.nowEpochMs === undefined ? {} : { nowEpochMs: options.nowEpochMs }),
    fileStore: options.fileStore,
    newId: () => createUuidV7(),
    commons: options.commons,
    ...(options.pixabay === undefined ? {} : { pixabay: options.pixabay }),
  });
