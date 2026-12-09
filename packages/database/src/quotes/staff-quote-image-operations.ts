import {
  asOpaqueId,
  createPublicQuoteImageOperations,
  createStaffQuoteImageOperations,
  type DocumentFileStore,
  type StaffQuoteOperationsDependencies,
  type PublicQuoteImageOperations,
  type StaffQuoteImageOperations,
  type StaffQuoteImageOperationsDependencies,
} from "@travelos/backend-core";

import { createUuidV7 } from "../uuidv7.js";
import { createStaffAccessRepository } from "../staff-access/staff-access-repository.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createShareTokenCrypto } from "../share-links/share-token-crypto.js";
import { createPostgresQuoteImageRepository } from "./quote-image-repository.js";

export type PostgresStaffQuoteImageOptions = Pick<
  StaffQuoteImageOperationsDependencies,
  "sessionResolver" | "nowEpochMs" | "fileStore" | "commons" | "pixabay"
>;

/** Authorized quote-picture use cases over the PostgreSQL adapter (files go through the encrypted store). */
export const createPostgresStaffQuoteImageOperations = (
  persistence: PostgresPersistence<Record<string, never>>,
  options: PostgresStaffQuoteImageOptions,
): StaffQuoteImageOperations =>
  createStaffQuoteImageOperations({
    repository: createPostgresQuoteImageRepository(persistence),
    authorizationRepository: createStaffAccessRepository(persistence),
    sessionResolver: options.sessionResolver,
    ...(options.nowEpochMs === undefined ? {} : { nowEpochMs: options.nowEpochMs }),
    fileStore: options.fileStore,
    newId: () => createUuidV7(),
    commons: options.commons,
    ...(options.pixabay === undefined ? {} : { pixabay: options.pixabay }),
  });

/** Token-only reads of a PROPOSAL picture; no staff session is involved. */
export const createPostgresPublicQuoteImageOperations = (
  persistence: PostgresPersistence<Record<string, never>>,
  options: { readonly fileStore: DocumentFileStore | null },
): PublicQuoteImageOperations =>
  createPublicQuoteImageOperations({
    repository: createPostgresQuoteImageRepository(persistence),
    shareTokens: createShareTokenCrypto(),
    fileStore: options.fileStore,
  });

/**
 * Duplicate quote: copies the PROPOSAL pictures of the source (a new encrypted file and row each) onto the new
 * quote, lines remapped by section and position. REFERENCE pictures stay with the source. A picture that cannot
 * be copied is cleaned up completely (its new row through the delete function, and its new file), counted in
 * `skipped` and logged with an error code only; the quote itself is already made.
 */
export const createQuoteImageCopier = (
  persistence: PostgresPersistence<Record<string, never>>,
  fileStore: DocumentFileStore | null,
): NonNullable<StaffQuoteOperationsDependencies["copyProposalImages"]> => {
  const repository = createPostgresQuoteImageRepository(persistence);
  return async (agencyId, source, created, authorization) => {
    const proposal = (source.images ?? []).filter((image) => image.purpose === "PROPOSAL");
    if (proposal.length === 0) return { aggregate: created, skipped: 0 };
    if (fileStore === null) return { aggregate: created, skipped: proposal.length };
    const lineKey = (line: { section: string; position: number }): string =>
      `${line.section}:${String(line.position)}`;
    const sourceLine = new Map(source.lines.map((line) => [line.id as string, lineKey(line)]));
    const createdLine = new Map(created.lines.map((line) => [lineKey(line), line.id as string]));
    const sourceQuote = asOpaqueId(source.quote.id);
    const targetQuote = asOpaqueId(created.quote.id);
    let skipped = 0;
    for (const image of proposal) {
      const newId = createUuidV7();
      let storagePath: string | null = null;
      let rowInserted = false;
      try {
        const stored = await repository.readImage(
          agencyId,
          sourceQuote,
          asOpaqueId(image.id),
          authorization,
        );
        if (stored === null) throw new Error("source missing");
        const bytes = await fileStore.read(stored.file);
        const file = await fileStore.put(newId, bytes);
        storagePath = file.storagePath;
        const outcome = await repository.insertImage(
          agencyId,
          targetQuote,
          { id: newId, file, mime: image.mime, width: image.width, height: image.height },
          authorization,
        );
        if (outcome !== "CREATED") throw new Error("insert refused");
        rowInserted = true;
        const lineId =
          image.lineId === null
            ? null
            : (createdLine.get(sourceLine.get(image.lineId) ?? "") ?? null);
        const copied = await repository.readImage(
          agencyId,
          targetQuote,
          asOpaqueId(newId),
          authorization,
        );
        if (copied === null) throw new Error("copy missing");
        const updated = await repository.updateImage(
          agencyId,
          targetQuote,
          asOpaqueId(newId),
          copied.record.lockVersion,
          {
            purpose: "PROPOSAL",
            lineId,
            isCover: image.isCover,
            caption: image.caption,
            position: image.position,
          },
          authorization,
        );
        if (updated !== "UPDATED") throw new Error("update refused");
        // The credits of an imported free picture travel with the copy.
        if (image.attribution !== null) {
          const credited = await repository.setAttribution(
            agencyId,
            targetQuote,
            asOpaqueId(newId),
            image.attribution,
            authorization,
          );
          if (credited !== "UPDATED") throw new Error("attribution refused");
        }
      } catch {
        skipped += 1;
        console.error(
          JSON.stringify({ event: "quote_image_copy_skipped", code: "IMAGE_COPY_FAILED" }),
        );
        if (rowInserted) {
          // The row goes first (through the delete function, with its current version), then the file.
          const current = await repository
            .readImage(agencyId, targetQuote, asOpaqueId(newId), authorization)
            .catch(() => null);
          await repository
            .deleteImage(
              agencyId,
              targetQuote,
              asOpaqueId(newId),
              current?.record.lockVersion ?? 0n,
              authorization,
            )
            .catch(() => undefined);
        }
        if (storagePath !== null) await fileStore.remove(storagePath).catch(() => undefined);
      }
    }
    const images = await repository.listImages(agencyId, targetQuote, authorization);
    return { aggregate: { ...created, images: images ?? [] }, skipped };
  };
};
