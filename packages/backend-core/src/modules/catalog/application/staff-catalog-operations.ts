import type { StaffAuthorizationOperationProof } from "../../../staff-access/authorization.js";
import type { StaffPermissionId } from "../../../staff-access/permission-registry.js";
import { asOpaqueId, type OpaqueId } from "../../../shared-kernel/opaque-id.js";
import {
  authorizeOperation,
  type StaffAuthorizationDependencies,
} from "../../trip-operations/application/staff-trip-operations.js";
import { InputValidationError } from "../../trip-operations/application/trip-slice.js";
import type { QuoteLineCategory } from "../../quotes/domain/quote-calculations.js";
import { catalogDraftFromPlace, type CatalogPlaceInput } from "../../places/domain/place-lookup.js";
import { QuoteLineNotFoundError, QuoteNotFoundError } from "../../quotes/domain/quote-model.js";
import type { QuoteRepository } from "../../quotes/application/staff-quote-operations.js";
import {
  CATALOG_SEARCH_MAX_LENGTH,
  CATALOG_SUPPLIER_LIMIT,
  CatalogItemArchivedError,
  CatalogItemNotFoundError,
  CatalogItemStaleError,
  normalizeCatalogSearch,
  validateCatalogItemDraft,
  validateCatalogListLimit,
  type CatalogItemDetails,
  type CatalogItemDraft,
  type CatalogItemRecord,
  type CatalogListQuery,
} from "../domain/catalog-item.js";

export const CATALOG_PERMISSION_REQUIREMENTS = Object.freeze({
  VIEW: Object.freeze(["quote.view"] as const satisfies readonly StaffPermissionId[]),
  EDIT: Object.freeze(["quote.edit"] as const satisfies readonly StaffPermissionId[]),
  SAVE_FROM_LINE: Object.freeze([
    "quote.view",
    "quote.edit",
  ] as const satisfies readonly StaffPermissionId[]),
});

export interface CatalogRepository {
  listItems(
    agencyId: OpaqueId,
    query: CatalogListQuery,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly CatalogItemRecord[]>;
  /** Distinct supplier names from the catalog and from quote lines, most used first. */
  listSuppliers(
    agencyId: OpaqueId,
    search: string | null,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<readonly string[]>;
  readItem(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<CatalogItemRecord | null>;
  createItem(
    agencyId: OpaqueId,
    draft: CatalogItemDraft,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<OpaqueId>;
  /** Outcome vocabulary: UPDATED, STALE, NOT_FOUND, ARCHIVED. */
  updateItem(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    expectedLockVersion: bigint,
    draft: CatalogItemDraft,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
  /** Outcome vocabulary: UPDATED, STALE, NOT_FOUND, ARCHIVED. */
  archiveItem(
    agencyId: OpaqueId,
    itemId: OpaqueId,
    expectedLockVersion: bigint,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<string>;
}

export interface StaffCatalogOperationsDependencies extends StaffAuthorizationDependencies {
  readonly repository: CatalogRepository;
  /** Read only: a saved line is copied from its quote aggregate. */
  readonly quoteRepository: QuoteRepository;
  /**
   * "Guardar no catálogo": copies the PROPOSAL pictures linked to the line (at most 12) onto the new item and
   * returns how many were copied. Absent: pictures are not copied.
   */
  readonly copyLineImages?: (
    agencyId: OpaqueId,
    source: { readonly quoteId: OpaqueId; readonly lineId: OpaqueId },
    itemId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ) => Promise<number>;
}

export interface StaffCatalogOperations {
  listItems(cookieHeader: unknown, query: CatalogListQuery): Promise<readonly CatalogItemRecord[]>;
  listSuppliers(cookieHeader: unknown, search: string | null): Promise<readonly string[]>;
  createItem(cookieHeader: unknown, input: unknown): Promise<CatalogItemRecord>;
  /** An accommodation catalog item from a place found by the lookup (see catalogDraftFromPlace). */
  createItemFromPlace(cookieHeader: unknown, place: CatalogPlaceInput): Promise<CatalogItemRecord>;
  updateItem(
    cookieHeader: unknown,
    itemId: OpaqueId,
    input: { readonly expectedLockVersion: bigint; readonly item: unknown },
  ): Promise<CatalogItemRecord>;
  archiveItem(
    cookieHeader: unknown,
    itemId: OpaqueId,
    expectedLockVersion: bigint,
  ): Promise<CatalogItemRecord>;
  /** Copies a quote line (in any quote the staff may view) into the catalog. */
  saveLineToCatalog(
    cookieHeader: unknown,
    quoteId: OpaqueId,
    lineId: OpaqueId,
  ): Promise<CatalogItemRecord>;
}

const POSTGRES_BIGINT_MAX = 9_223_372_036_854_775_807n;

const invalid = (message: string): never => {
  throw new InputValidationError(message);
};

const requireId = (value: unknown, label: string): OpaqueId => {
  try {
    return asOpaqueId(value as string);
  } catch {
    return invalid(`${label} is invalid`);
  }
};

const requireLockVersion = (value: unknown): bigint => {
  if (typeof value !== "bigint" || value < 0n || value > POSTGRES_BIGINT_MAX) {
    invalid("Catalog expected lock version is invalid");
  }
  return value as bigint;
};

const requireSearch = (value: string | null): string | null => {
  if (value === null) return null;
  const trimmed = value.trim().slice(0, CATALOG_SEARCH_MAX_LENGTH);
  return trimmed === "" ? null : normalizeCatalogSearch(trimmed);
};

/** Line details to catalog details: only the keys the line actually uses, never empty strings. */
export const catalogDetailsFromLine = (line: {
  readonly category: QuoteLineCategory;
  readonly fromIata: string | null;
  readonly toIata: string | null;
  readonly departTime: string | null;
  readonly arriveTime: string | null;
  readonly carrier: string | null;
  readonly flightNumber: string | null;
  readonly baggage: string | null;
  readonly roomType: string | null;
  readonly boardBasis: string | null;
  readonly location: string | null;
}): CatalogItemDetails | null => {
  const candidates: Record<string, string | null> = {
    fromIata: line.fromIata,
    toIata: line.toIata,
    departTime: line.departTime,
    arriveTime: line.arriveTime,
    carrier: line.carrier,
    flightNumber: line.flightNumber,
    baggage: line.baggage,
    roomType: line.roomType,
    boardBasis: line.boardBasis,
    location: line.location,
  };
  const entries = Object.entries(candidates).filter(
    (entry): entry is [string, string] => entry[1] !== null && entry[1] !== "",
  );
  return entries.length === 0 ? null : (Object.fromEntries(entries) as CatalogItemDetails);
};

const assertWriteOutcome = (outcome: string): void => {
  switch (outcome) {
    case "UPDATED":
    case "CREATED":
      return;
    case "NOT_FOUND":
      throw new CatalogItemNotFoundError();
    case "STALE":
      throw new CatalogItemStaleError();
    case "ARCHIVED":
      throw new CatalogItemArchivedError();
    default:
      throw new Error(`Unexpected catalog write outcome: ${outcome}`);
  }
};

export const createStaffCatalogOperations = (
  dependencies: StaffCatalogOperationsDependencies,
): StaffCatalogOperations => {
  const repository = dependencies.repository;

  const readBack = async (
    agencyId: OpaqueId,
    itemId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
  ): Promise<CatalogItemRecord> => {
    const item = await repository.readItem(agencyId, itemId, authorization);
    if (item === null) throw new CatalogItemNotFoundError();
    return item;
  };

  return {
    async listItems(cookieHeader, query) {
      const limit = validateCatalogListLimit(query.limit);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.VIEW,
      );
      return repository.listItems(
        asOpaqueId(authorization.session.agencyId),
        { q: requireSearch(query.q), category: query.category, limit },
        authorization,
      );
    },

    async listSuppliers(cookieHeader, search) {
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.VIEW,
      );
      const names = await repository.listSuppliers(
        asOpaqueId(authorization.session.agencyId),
        requireSearch(search),
        authorization,
      );
      return names.slice(0, CATALOG_SUPPLIER_LIMIT);
    },

    async createItem(cookieHeader, input) {
      const draft = validateCatalogItemDraft(input);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.EDIT,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      const itemId = await repository.createItem(agencyId, draft, authorization);
      return readBack(agencyId, itemId, authorization);
    },

    async createItemFromPlace(cookieHeader, place) {
      const draft = validateCatalogItemDraft(catalogDraftFromPlace(place));
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.EDIT,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      const itemId = await repository.createItem(agencyId, draft, authorization);
      return readBack(agencyId, itemId, authorization);
    },

    async updateItem(cookieHeader, itemId, input) {
      const key = requireId(itemId, "Catalog item");
      const expected = requireLockVersion(input.expectedLockVersion);
      const draft = validateCatalogItemDraft(input.item);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.EDIT,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      assertWriteOutcome(
        await repository.updateItem(agencyId, key, expected, draft, authorization),
      );
      return readBack(agencyId, key, authorization);
    },

    async archiveItem(cookieHeader, itemId, expectedLockVersion) {
      const key = requireId(itemId, "Catalog item");
      const expected = requireLockVersion(expectedLockVersion);
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.EDIT,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      assertWriteOutcome(await repository.archiveItem(agencyId, key, expected, authorization));
      return readBack(agencyId, key, authorization);
    },

    async saveLineToCatalog(cookieHeader, quoteId, lineId) {
      const quoteKey = requireId(quoteId, "Quote");
      const lineKey = requireId(lineId, "Line");
      const authorization = await authorizeOperation(
        dependencies,
        cookieHeader,
        null,
        CATALOG_PERMISSION_REQUIREMENTS.SAVE_FROM_LINE,
      );
      const agencyId = asOpaqueId(authorization.session.agencyId);
      const aggregate = await dependencies.quoteRepository.readAggregate(
        agencyId,
        quoteKey,
        authorization,
      );
      if (aggregate === null) throw new QuoteNotFoundError();
      const line = aggregate.lines.find((entry) => entry.id === lineKey);
      if (line === undefined) throw new QuoteLineNotFoundError();
      const draft = validateCatalogItemDraft({
        category: line.category,
        service: line.service,
        supplierName: line.supplier,
        description: line.description,
        netSupplierMinor: line.netSupplierMinor,
        recommendedMinor: line.recommendedMinor,
        pvpMinor: line.pvpMinor,
        imageUrl: line.imageUrl,
        details: catalogDetailsFromLine(line),
      });
      const itemId = await repository.createItem(agencyId, draft, authorization);
      // The line's proposal pictures follow into the catalog; a picture that cannot be copied is left out.
      await dependencies.copyLineImages?.(
        agencyId,
        { quoteId: quoteKey, lineId: lineKey },
        itemId,
        authorization,
      );
      return readBack(agencyId, itemId, authorization);
    },
  };
};
