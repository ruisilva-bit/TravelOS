import {
  type NewQuoteImage,
  type OpaqueId,
  type QuoteImagePatch,
  type QuoteImageRecord,
  type QuoteImageRepository,
  type SharedQuoteImage,
  type StaffAuthorizationOperationProof,
  type StaffPermissionId,
  type StoredQuoteImage,
  type StoredDocumentFile,
  type QuoteImageInsertOutcome,
  type QuoteImageAttribution,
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

export const QUOTE_IMAGE_SELECT = `
  image."id"::text AS "id",
  image."quoteId"::text AS "quoteId",
  image.mime,
  image."sizeBytes",
  image.width,
  image.height,
  image.purpose,
  image."lineId"::text AS "lineId",
  image."isCover",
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

export type QuoteImageRow = {
  readonly id: string;
  readonly quoteId: string;
  readonly mime: QuoteImageRecord["mime"];
  readonly sizeBytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly purpose: QuoteImageRecord["purpose"];
  readonly lineId: string | null;
  readonly isCover: boolean;
  readonly caption: string | null;
  readonly position: number;
  readonly attribution: QuoteImageAttribution | null;
  readonly lockVersion: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly storagePath: string;
  readonly encryptionIv: Buffer;
  readonly authTag: Buffer;
  readonly sha256: string;
};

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

/** Metadata only: the storage fields never reach the record. */
export const mapQuoteImage = (row: QuoteImageRow): QuoteImageRecord => ({
  id: row.id,
  quoteId: row.quoteId,
  mime: row.mime,
  sizeBytes: row.sizeBytes,
  width: row.width,
  height: row.height,
  purpose: row.purpose,
  lineId: row.lineId,
  isCover: row.isCover,
  caption: row.caption,
  position: row.position,
  attribution: parseAttribution(row.attribution),
  lockVersion: BigInt(row.lockVersion),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const fileOf = (row: QuoteImageRow): StoredDocumentFile => ({
  storagePath: row.storagePath,
  encryptionIv: new Uint8Array(row.encryptionIv),
  authTag: new Uint8Array(row.authTag),
  sha256: row.sha256,
  sizeBytes: row.sizeBytes,
});

const outcomeOf = (rows: readonly { readonly result: string }[]): string => {
  const result = rows[0]?.result;
  if (result === undefined) throw new Error("Quote image function returned no outcome");
  return result;
};

export const createPostgresQuoteImageRepository = (
  persistence: PostgresPersistence<DatabaseShape>,
): QuoteImageRepository => {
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

  const quoteExists = async (
    database: Kysely<DatabaseShape>,
    agencyId: OpaqueId,
    quoteId: OpaqueId,
  ) =>
    (
      await sql<{ readonly id: string }>`
        SELECT quote."id"::text AS "id" FROM "sales"."quote" AS quote
         WHERE quote."agencyId" = ${agencyId}::uuid AND quote."id" = ${quoteId}::uuid
      `.execute(database)
    ).rows.length > 0;

  return {
    async listImages(agencyId, quoteId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        if (!(await quoteExists(database, agencyId, quoteId))) return null;
        const rows = (
          await sql<QuoteImageRow>`
            SELECT ${sql.raw(QUOTE_IMAGE_SELECT)}
              FROM "sales"."quote_image" AS image
             WHERE image."agencyId" = ${agencyId}::uuid AND image."quoteId" = ${quoteId}::uuid
             ORDER BY image."position", image."id"
          `.execute(database)
        ).rows;
        return rows.map(mapQuoteImage);
      });
    },

    async readImage(agencyId, quoteId, imageId, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.VIEW, async (database) => {
        const row = (
          await sql<QuoteImageRow>`
            SELECT ${sql.raw(QUOTE_IMAGE_SELECT)}
              FROM "sales"."quote_image" AS image
             WHERE image."agencyId" = ${agencyId}::uuid AND image."quoteId" = ${quoteId}::uuid
               AND image."id" = ${imageId}::uuid
          `.execute(database)
        ).rows[0];
        if (row === undefined) return null;
        const stored: StoredQuoteImage = {
          record: mapQuoteImage(row),
          file: fileOf(row),
          sha256: row.sha256,
        };
        return stored;
      });
    },

    async insertImage(
      agencyId,
      quoteId,
      image: NewQuoteImage,
      authorization,
    ): Promise<QuoteImageInsertOutcome> {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) => {
        const outcome = outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.insert_quote_image(
                ${agencyId}::uuid, ${quoteId}::uuid, ${image.id}::uuid, ${image.file.storagePath}, ${image.mime},
                ${image.file.sizeBytes}::integer, ${image.width}::integer, ${image.height}::integer,
                ${image.file.sha256}, ${Buffer.from(image.file.encryptionIv)}::bytea,
                ${Buffer.from(image.file.authTag)}::bytea
              ) AS "result"
            `.execute(database)
          ).rows,
        );
        if (outcome !== "CREATED" && outcome !== "NOT_FOUND" && outcome !== "TOO_MANY") {
          throw new Error(`Unexpected quote image insert outcome: ${outcome}`);
        }
        return outcome;
      });
    },

    async setAttribution(agencyId, quoteId, imageId, attribution, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.set_quote_image_attribution(
                ${agencyId}::uuid, ${quoteId}::uuid, ${imageId}::uuid, ${JSON.stringify(attribution)}::jsonb
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async updateImage(
      agencyId,
      quoteId,
      imageId,
      expectedLockVersion,
      patch: QuoteImagePatch,
      authorization,
    ) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.update_quote_image(
                ${agencyId}::uuid, ${quoteId}::uuid, ${imageId}::uuid, ${expectedLockVersion.toString()}::bigint,
                ${patch.purpose}, ${patch.lineId}::uuid, ${patch.isCover}, ${patch.caption}, ${patch.position}::integer
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async deleteImage(agencyId, quoteId, imageId, expectedLockVersion, authorization) {
      return inTransaction(agencyId, authorization, PERMISSIONS.EDIT, async (database) =>
        outcomeOf(
          (
            await sql<{ result: string }>`
              SELECT sales.delete_quote_image(
                ${agencyId}::uuid, ${quoteId}::uuid, ${imageId}::uuid, ${expectedLockVersion.toString()}::bigint
              ) AS "result"
            `.execute(database)
          ).rows,
        ),
      );
    },

    async readSharedImage(
      tokenHash: Uint8Array,
      imageId: string,
    ): Promise<SharedQuoteImage | null> {
      // Public read: no staff session. The SECURITY DEFINER function returns only a live link's PROPOSAL picture
      // that its own snapshot names.
      const row = (
        await persistence.transaction.runInTransaction(async (context) =>
          persistence.withTransactionContext(context, async (database) =>
            sql<{
              storagePath: string;
              mime: string;
              sizeBytes: number;
              sha256: string;
              encryptionIv: Buffer;
              authTag: Buffer;
            }>`
              SELECT "storagePath", mime, "sizeBytes", sha256, "encryptionIv", "authTag"
                FROM sales.read_quote_share_image(${Buffer.from(tokenHash)}, ${imageId}::uuid)
            `.execute(database),
          ),
        )
      ).rows[0];
      if (row === undefined) return null;
      return {
        mime: row.mime,
        file: {
          storagePath: row.storagePath,
          encryptionIv: new Uint8Array(row.encryptionIv),
          authTag: new Uint8Array(row.authTag),
          sha256: row.sha256,
          sizeBytes: row.sizeBytes,
        },
      };
    },
  };
};
