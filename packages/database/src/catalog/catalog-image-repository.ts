import {
  type CatalogImagePatch,
  type CatalogImageRecord,
  type CatalogImageRepository,
  type NewCatalogImage,
  type OpaqueId,
  type QuoteImageAttribution,
  type StaffAuthorizationOperationProof,
  type StaffPermissionId,
  type StoredCatalogImage,
  type StoredDocumentFile,
} from "@travelos/backend-core";
import { sql, type Kysely } from "kysely";

import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import {
  assertStaffAuthorizationInTransaction,
  mapPostgresMutationError,
} from "../trip-operations/operational-slice-repository.js";

type DatabaseShape = Record<string, never>;

/** Permission policy: reads need quote.view, every change needs quote.edit (re-checked inside each transaction). */
const PERMISSIONS = Object.freeze({
  VIEW: Object.freeze(["quote.view"] as const satisfies readonly StaffPermissionId[]),
  EDIT: Object.freeze(["quote.edit"] as const satisfies readonly StaffPermissionId[]),
});

const SELECT = `
  image."id"::text AS "id",
  image."catalogItemId"::text AS "catalogItemId",
  image.mime,
  image."sizeBytes",
  image.width,
  image.height,
  image.caption,
  image."position",
  image.attribution,
  image."lockVersion"::text AS "lockVersion",
  image."createdAt",
  image."updatedAt",
  image."storagePath",
  image."encryptionIv",
  image."authTag",
  image.sha256
`;

interface CatalogImageRow {
  readonly id: string;
  readonly catalogItemId: string;
  readonly mime: CatalogImageRecord["mime"];
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly caption: string | null;
  readonly position: number;
  readonly attribution: unknown;
  readonly lockVersion: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly storagePath: string;
  readonly encryptionIv: Buffer;
  readonly authTag: Buffer;
  readonly sha256: string;
}

/** The stored credits, read back only in their own shape (anything else reads as no credits). */
const parseAttribution = (value: unknown): QuoteImageAttribution | null => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const text = (field: unknown): string | null => (typeof field === "string" ? field : null);
  const licence = text(record["licence"]);
  if (licence === null) return null;
  return {
    author: text(record["author"]),
    licence,
    licenceUrl: text(record["licenceUrl"]),
    sourceUrl: text(record["sourceUrl"]),
  };
};

const mapRecord = (row: CatalogImageRow): CatalogImageRecord => ({
  id: row.id,
  catalogItemId: row.catalogItemId,
  mime: row.mime,
  sizeBytes: row.sizeBytes,
  width: row.width,
  height: row.height,
  caption: row.caption,
  position: row.position,
  attribution: parseAttribution(row.attribution),
  lockVersion: BigInt(row.lockVersion),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const fileOf = (row: CatalogImageRow): StoredDocumentFile => ({
  storagePath: row.storagePath,
  encryptionIv: new Uint8Array(row.encryptionIv),
  authTag: new Uint8Array(row.authTag),
  sha256: row.sha256,
  sizeBytes: row.sizeBytes,
});

const outcomeOf = (rows: readonly { readonly result: string }[]): string => {
  const result = rows[0]?.result;
  if (result === undefined) throw new Error("Catalog image function returned no outcome");
  return result;
};

export const createPostgresCatalogImageRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): CatalogImageRepository => {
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

  return {
    async listImages(agencyId, itemId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const exists = await sql<{ readonly id: string }>`
          SELECT item."id"::text AS "id" FROM "sales"."catalog_item" AS item
           WHERE item."agencyId" = ${agencyId}::uuid AND item."id" = ${itemId}::uuid
        `.execute(database);
        if (exists.rows.length === 0) return null;
        const rows = (
          await sql<CatalogImageRow>`
            SELECT ${sql.raw(SELECT)}
              FROM "sales"."catalog_image" AS image
             WHERE image."agencyId" = ${agencyId}::uuid AND image."catalogItemId" = ${itemId}::uuid
             ORDER BY image."position", image."id"
          `.execute(database)
        ).rows;
        return rows.map(mapRecord);
      });
    },

    async readImage(agencyId, itemId, imageId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const row = (
          await sql<CatalogImageRow>`
            SELECT ${sql.raw(SELECT)}
              FROM "sales"."catalog_image" AS image
             WHERE image."agencyId" = ${agencyId}::uuid AND image."catalogItemId" = ${itemId}::uuid
               AND image."id" = ${imageId}::uuid
          `.execute(database)
        ).rows[0];
        if (row === undefined) return null;
        const stored: StoredCatalogImage = { record: mapRecord(row), file: fileOf(row) };
        return stored;
      });
    },

    async insertImage(agencyId, itemId, image: NewCatalogImage, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) => {
        const outcome = outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.insert_catalog_image(
                ${agencyId}::uuid, ${itemId}::uuid, ${image.id}::uuid, ${image.file.storagePath}, ${image.mime},
                ${image.file.sizeBytes}::integer, ${image.width}::integer, ${image.height}::integer,
                ${image.file.sha256}, ${Buffer.from(image.file.encryptionIv)}::bytea,
                ${Buffer.from(image.file.authTag)}::bytea, ${image.caption},
                ${image.attribution === null ? null : JSON.stringify(image.attribution)}::jsonb
              ) AS "result"
            `.execute(database)
          ).rows,
        );
        if (outcome !== "CREATED" && outcome !== "NOT_FOUND" && outcome !== "TOO_MANY") {
          throw new Error(`Unexpected catalog image insert outcome: ${outcome}`);
        }
        return outcome;
      });
    },

    async updateImage(
      agencyId,
      itemId,
      imageId,
      expectedLockVersion,
      patch: CatalogImagePatch,
      authorization,
    ) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.update_catalog_image(
                ${agencyId}::uuid, ${itemId}::uuid, ${imageId}::uuid, ${expectedLockVersion.toString()}::bigint,
                ${patch.caption}, ${patch.position}::integer
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async deleteImage(agencyId, itemId, imageId, expectedLockVersion, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.delete_catalog_image(
                ${agencyId}::uuid, ${itemId}::uuid, ${imageId}::uuid, ${expectedLockVersion.toString()}::bigint
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },
  };
};
