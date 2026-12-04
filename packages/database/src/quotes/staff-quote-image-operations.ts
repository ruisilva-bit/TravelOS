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
  "sessionResolver" | "nowEpochMs" | "fileStore"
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
 * be copied is skipped; the quote itself is already made.
 */
export const createQuoteImageCopier = (
  persistence: PostgresPersistence<Record<string, never>>,
  fileStore: DocumentFileStore | null,
): NonNullable<StaffQuoteOperationsDependencies["copyProposalImages"]> => {
  const repository = createPostgresQuoteImageRepository(persistence);
  return async (agencyId, source, created, authorization) => {
    const proposal = (source.images ?? []).filter((image) => image.purpose === "PROPOSAL");
    if (fileStore === null || proposal.length === 0) return created;
    const lineKey = (line: { section: string; position: number }): string =>
      `${line.section}:${String(line.position)}`;
    const sourceLine = new Map(source.lines.map((line) => [line.id as string, lineKey(line)]));
    const createdLine = new Map(created.lines.map((line) => [lineKey(line), line.id as string]));
    for (const image of proposal) {
      const stored = await repository.readImage(
        agencyId,
        asOpaqueId(source.quote.id),
        asOpaqueId(image.id),
        authorization,
      );
      if (stored === null) continue;
      const newId = createUuidV7();
      let storagePath: string | null = null;
      try {
        const bytes = await fileStore.read(stored.file);
        const file = await fileStore.put(newId, bytes);
        storagePath = file.storagePath;
        const outcome = await repository.insertImage(
          agencyId,
          asOpaqueId(created.quote.id),
          { id: newId, file, mime: image.mime, width: image.width, height: image.height },
          authorization,
        );
        if (outcome !== "CREATED") throw new Error("copy refused");
        const lineId =
          image.lineId === null
            ? null
            : (createdLine.get(sourceLine.get(image.lineId) ?? "") ?? null);
        const copied = await repository.readImage(
          agencyId,
          asOpaqueId(created.quote.id),
          asOpaqueId(newId),
          authorization,
        );
        if (copied === null) throw new Error("copy missing");
        const updated = await repository.updateImage(
          agencyId,
          asOpaqueId(created.quote.id),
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
        if (updated !== "UPDATED") throw new Error("copy not updated");
      } catch {
        if (storagePath !== null) await fileStore.remove(storagePath).catch(() => undefined);
      }
    }
    const images = await repository.listImages(
      agencyId,
      asOpaqueId(created.quote.id),
      authorization,
    );
    return { ...created, images: images ?? [] };
  };
};
