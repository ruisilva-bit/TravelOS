import {
  createStaffCatalogOperations,
  type StaffCatalogOperations,
  type StaffCatalogOperationsDependencies,
} from "@travelos/backend-core";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createStaffAccessRepository } from "../staff-access/staff-access-repository.js";
import { createPostgresQuoteRepository } from "../quotes/quote-repository.js";
import { createPostgresCatalogRepository } from "./catalog-repository.js";

export type PostgresStaffCatalogDependencies = Pick<
  StaffCatalogOperationsDependencies,
  "sessionResolver" | "nowEpochMs" | "copyLineImages"
>;

/** Authorized catalog use cases over the PostgreSQL adapter. */
export const createPostgresStaffCatalogOperations = (
  persistence: PostgresPersistence<Record<string, never>>,
  dependencies: PostgresStaffCatalogDependencies,
): StaffCatalogOperations =>
  createStaffCatalogOperations({
    ...dependencies,
    repository: createPostgresCatalogRepository(persistence),
    quoteRepository: createPostgresQuoteRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
  });
