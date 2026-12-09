import {
  asOpaqueId,
  type CatalogItemDetails,
  type CatalogItemDraft,
  type CatalogItemRecord,
  type CatalogListQuery,
  type CatalogRepository,
  type OpaqueId,
  type StaffAuthorizationOperationProof,
  type StaffPermissionId,
  CATALOG_SEARCH_FROM,
  CATALOG_SEARCH_TO,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import {
  assertStaffAuthorizationInTransaction,
  mapPostgresMutationError,
} from "../trip-operations/operational-slice-repository.js";
import { createUuidV7 } from "../uuidv7.js";

type DatabaseShape = Record<string, never>;

const PERMISSIONS = Object.freeze({
  VIEW: Object.freeze(["quote.view"] as const satisfies readonly StaffPermissionId[]),
  EDIT: Object.freeze(["quote.edit"] as const satisfies readonly StaffPermissionId[]),
});

const iso = (value: Date): string => value.toISOString();
const money = (value: string | null): bigint | null => (value === null ? null : BigInt(value));
const moneyText = (value: bigint | null): string | null =>
  value === null ? null : value.toString();

/** Column list shared by every catalog read; names match CatalogItemRecord. */
export const CATALOG_COLUMNS = sql`
  item."id"::text AS "id",
  item."agencyId"::text AS "agencyId",
  item."category",
  item."service",
  item."supplierName",
  item."description",
  item."netSupplierMinor"::text AS "netSupplierMinor",
  item."recommendedMinor"::text AS "recommendedMinor",
  item."pvpMinor"::text AS "pvpMinor",
  item."currency"::text AS "currency",
  item."details",
  item."imageUrl",
  item."archived",
  item."useCount",
  item."lastUsedAt",
  item."createdAt",
  item."updatedAt",
  item."lockVersion"::text AS "lockVersion",
  (SELECT image."id"::text FROM "sales"."catalog_image" AS image
    WHERE image."catalogItemId" = item."id" AND image."agencyId" = item."agencyId"
    ORDER BY image."position", image."id" LIMIT 1) AS "firstImageId",
  (SELECT count(*)::integer FROM "sales"."catalog_image" AS image
    WHERE image."catalogItemId" = item."id" AND image."agencyId" = item."agencyId") AS "imageCount"
`;

export interface CatalogRow {
  readonly id: string;
  readonly agencyId: string;
  readonly category: CatalogItemRecord["category"];
  readonly service: string;
  readonly supplierName: string | null;
  readonly description: string | null;
  readonly netSupplierMinor: string | null;
  readonly recommendedMinor: string | null;
  readonly pvpMinor: string | null;
  readonly currency: string;
  readonly details: CatalogItemDetails | null;
  readonly imageUrl: string | null;
  readonly archived: boolean;
  readonly useCount: number;
  readonly lastUsedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly lockVersion: string;
  readonly firstImageId: string | null;
  readonly imageCount: number;
}

export const mapCatalogRow = (row: CatalogRow): CatalogItemRecord => ({
  id: asOpaqueId(row.id),
  agencyId: asOpaqueId(row.agencyId),
  category: row.category,
  service: row.service,
  supplierName: row.supplierName,
  description: row.description,
  netSupplierMinor: money(row.netSupplierMinor),
  recommendedMinor: money(row.recommendedMinor),
  pvpMinor: money(row.pvpMinor),
  currency: row.currency,
  details: row.details,
  imageUrl: row.imageUrl,
  archived: row.archived,
  useCount: row.useCount,
  lastUsedAt: row.lastUsedAt === null ? null : iso(row.lastUsedAt),
  createdAt: iso(row.createdAt),
  updatedAt: iso(row.updatedAt),
  lockVersion: BigInt(row.lockVersion),
  firstImageId: row.firstImageId,
  imageCount: row.imageCount,
});

/** SQL LIKE pattern for a search term, with LIKE metacharacters escaped. */
const likePattern = (term: string): string =>
  `%${term.replace(/[\\%_]/gu, (match) => `\\${match}`)}%`;

const outcomeOf = (rows: readonly { readonly result: string }[]): string => {
  const row = rows[0];
  if (row === undefined) throw new Error("PostgreSQL returned no catalog command outcome");
  return row.result;
};

export const createPostgresCatalogRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): CatalogRepository => {
  const inTransaction = async <Result>(
    agencyId: OpaqueId,
    authorization: StaffAuthorizationOperationProof,
    permissions: readonly StaffPermissionId[],
    work: (database: Kysely<DatabaseShape>) => Promise<Result>,
  ): Promise<Result> => {
    try {
      return await persistence.transaction.runInTransaction(async (context) =>
        persistence.withTransactionContext(context, async (database) => {
          await assertStaffAuthorizationInTransaction(
            database,
            { ...authorization, requiredPermissionIds: [...permissions] },
            agencyId,
            permissions,
          );
          return work(database);
        }),
      );
    } catch (error) {
      throw mapPostgresMutationError(error);
    }
  };

  const detailsParam = (details: CatalogItemDetails | null): string | null =>
    details === null ? null : JSON.stringify(details);

  return {
    async listItems(agencyId, query: CatalogListQuery, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const search = query.q === null ? null : likePattern(query.q);
        const rows = (
          await sql<CatalogRow>`
            SELECT ${CATALOG_COLUMNS}
              FROM "sales"."catalog_item" AS item
             WHERE item."agencyId" = ${agencyId}::uuid AND NOT item."archived"
               AND (${query.category}::text IS NULL OR item."category" = ${query.category}::text)
               AND (
                 ${search}::text IS NULL
                 OR translate(lower(item."service"), ${CATALOG_SEARCH_FROM}::text, ${CATALOG_SEARCH_TO}::text) LIKE ${search}::text
                 OR translate(lower(coalesce(item."supplierName", '')), ${CATALOG_SEARCH_FROM}::text, ${CATALOG_SEARCH_TO}::text) LIKE ${search}::text
                 OR translate(lower(coalesce(item."description", '')), ${CATALOG_SEARCH_FROM}::text, ${CATALOG_SEARCH_TO}::text) LIKE ${search}::text
               )
             ORDER BY item."useCount" DESC, item."lastUsedAt" DESC NULLS LAST, item."updatedAt" DESC, item."id" DESC
             LIMIT ${query.limit}
          `.execute(database)
        ).rows;
        return rows.map(mapCatalogRow);
      });
    },

    async listSuppliers(agencyId, search, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const pattern = search === null ? null : likePattern(search);
        const rows = (
          await sql<{ readonly name: string }>`
            SELECT suppliers.name
              FROM (
                SELECT item."supplierName" AS name
                  FROM "sales"."catalog_item" AS item
                 WHERE item."agencyId" = ${agencyId}::uuid AND NOT item."archived" AND item."supplierName" IS NOT NULL
                UNION ALL
                SELECT line."supplier" AS name
                  FROM "sales"."quote_line" AS line
                 WHERE line."agencyId" = ${agencyId}::uuid AND line."supplier" IS NOT NULL
              ) AS suppliers
             WHERE btrim(suppliers.name) <> ''
               AND (
                 ${pattern}::text IS NULL
                 OR translate(lower(suppliers.name), ${CATALOG_SEARCH_FROM}::text, ${CATALOG_SEARCH_TO}::text) LIKE ${pattern}::text
               )
             GROUP BY suppliers.name
             ORDER BY count(*) DESC, suppliers.name
             LIMIT 20
          `.execute(database)
        ).rows;
        return rows.map((row) => row.name);
      });
    },

    async readItem(agencyId, itemId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const row = (
          await sql<CatalogRow>`
            SELECT ${CATALOG_COLUMNS}
              FROM "sales"."catalog_item" AS item
             WHERE item."agencyId" = ${agencyId}::uuid AND item."id" = ${itemId}::uuid
          `.execute(database)
        ).rows[0];
        return row === undefined ? null : mapCatalogRow(row);
      });
    },

    async createItem(agencyId, draft: CatalogItemDraft, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) => {
        const itemId = createUuidV7();
        const outcome = outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.create_catalog_item(
                ${agencyId}::uuid, ${itemId}::uuid, ${draft.category}, ${draft.service}, ${draft.supplierName},
                ${draft.description}, ${moneyText(draft.netSupplierMinor)}::bigint,
                ${moneyText(draft.recommendedMinor)}::bigint, ${moneyText(draft.pvpMinor)}::bigint,
                ${draft.currency}, ${detailsParam(draft.details)}::jsonb, ${draft.imageUrl}
              ) AS "result"
            `.execute(database)
          ).rows,
        );
        if (outcome !== "CREATED") throw new Error(`Unexpected catalog create outcome: ${outcome}`);
        return asOpaqueId(itemId);
      });
    },

    async updateItem(agencyId, itemId, expectedLockVersion, draft, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.update_catalog_item(
                ${agencyId}::uuid, ${itemId}::uuid, ${expectedLockVersion.toString()}::bigint,
                ${draft.category}, ${draft.service}, ${draft.supplierName}, ${draft.description},
                ${moneyText(draft.netSupplierMinor)}::bigint, ${moneyText(draft.recommendedMinor)}::bigint,
                ${moneyText(draft.pvpMinor)}::bigint, ${draft.currency}, ${detailsParam(draft.details)}::jsonb,
                ${draft.imageUrl}
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async archiveItem(agencyId, itemId, expectedLockVersion, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.archive_catalog_item(${agencyId}::uuid, ${itemId}::uuid, ${expectedLockVersion.toString()}::bigint) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },
  };
};
