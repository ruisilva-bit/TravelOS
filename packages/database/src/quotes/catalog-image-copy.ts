import {
  asOpaqueId,
  type DocumentFileStore,
  type StaffCatalogOperationsDependencies,
  type StaffQuoteOperationsDependencies,
  CATALOG_IMAGES_MAX_PER_ITEM,
} from "@travelos/backend-core";

import { createPostgresCatalogImageRepository } from "../catalog/catalog-image-repository.js";
import type { PostgresPersistence } from "../postgres/postgres-persistence.js";
import { createUuidV7 } from "../uuidv7.js";
import { createPostgresQuoteImageRepository } from "./quote-image-repository.js";

type Persistence = PostgresPersistence<Record<string, never>>;

const logSkipped = (event: string): void => {
  console.error(JSON.stringify({ event, code: "IMAGE_COPY_FAILED" }));
};

/**
 * A catalog item was put in a quote: each picture of the item becomes a PROPOSAL picture of the quote linked to
 * the line (new encrypted file in the quote-pictures store, credits and caption kept). At the cap of 60 pictures
 * the rest is skipped. A picture that cannot be copied is cleaned up completely (row and file), counted as
 * skipped and logged with an error code only; the line itself is already made. Null when the item is unknown.
 */
export const createCatalogImageToQuoteCopier = (
  persistence: Persistence,
  stores: {
    readonly catalogStore: DocumentFileStore | null;
    readonly quoteStore: DocumentFileStore | null;
  },
): NonNullable<StaffQuoteOperationsDependencies["copyCatalogImages"]> => {
  const catalog = createPostgresCatalogImageRepository(persistence);
  const quotes = createPostgresQuoteImageRepository(persistence);
  return async (agencyId, target, authorization) => {
    const { catalogStore, quoteStore } = stores;
    const listed = await catalog.listImages(agencyId, target.catalogItemId, authorization);
    if (listed === null) return null;
    if (catalogStore === null || quoteStore === null) {
      return { added: 0, skipped: 0, unavailable: true };
    }
    // Pictures already on this line with the same content (the same item picked again) are not copied twice.
    const present = new Set<string>();
    for (const existing of (await quotes.listImages(agencyId, target.quoteId, authorization)) ??
      []) {
      if (existing.purpose !== "PROPOSAL" || existing.lineId !== target.lineId) continue;
      const stored = await quotes.readImage(
        agencyId,
        target.quoteId,
        asOpaqueId(existing.id),
        authorization,
      );
      if (stored !== null) present.add(stored.file.sha256);
    }
    let added = 0;
    let skipped = 0;
    for (const [index, image] of listed.entries()) {
      const newId = createUuidV7();
      let storagePath: string | null = null;
      let rowInserted = false;
      try {
        const stored = await catalog.readImage(
          agencyId,
          target.catalogItemId,
          asOpaqueId(image.id),
          authorization,
        );
        if (stored === null) throw new Error("source missing");
        if (present.has(stored.file.sha256)) continue;
        present.add(stored.file.sha256);
        const file = await quoteStore.put(newId, await catalogStore.read(stored.file));
        storagePath = file.storagePath;
        const outcome = await quotes.insertImage(
          agencyId,
          target.quoteId,
          { id: newId, file, mime: image.mime, width: image.width, height: image.height },
          authorization,
        );
        if (outcome === "TOO_MANY") {
          // The quote is full: this picture and every one after it are left out.
          await quoteStore.remove(file.storagePath).catch(() => undefined);
          skipped += listed.length - index;
          break;
        }
        if (outcome !== "CREATED") throw new Error("insert refused");
        rowInserted = true;
        const copied = await quotes.readImage(
          agencyId,
          target.quoteId,
          asOpaqueId(newId),
          authorization,
        );
        if (copied === null) throw new Error("copy missing");
        const updated = await quotes.updateImage(
          agencyId,
          target.quoteId,
          asOpaqueId(newId),
          copied.record.lockVersion,
          {
            purpose: "PROPOSAL",
            lineId: target.lineId,
            isCover: false,
            caption: image.caption,
            position: copied.record.position,
          },
          authorization,
        );
        if (updated !== "UPDATED") throw new Error("update refused");
        if (image.attribution !== null) {
          const credited = await quotes.setAttribution(
            agencyId,
            target.quoteId,
            asOpaqueId(newId),
            image.attribution,
            authorization,
          );
          if (credited !== "UPDATED") throw new Error("attribution refused");
        }
        added += 1;
      } catch {
        skipped += 1;
        logSkipped("catalog_image_copy_skipped");
        if (rowInserted) {
          const current = await quotes
            .readImage(agencyId, target.quoteId, asOpaqueId(newId), authorization)
            .catch(() => null);
          await quotes
            .deleteImage(
              agencyId,
              target.quoteId,
              asOpaqueId(newId),
              current?.record.lockVersion ?? 0n,
              authorization,
            )
            .catch(() => undefined);
        }
        if (storagePath !== null) await quoteStore.remove(storagePath).catch(() => undefined);
      }
    }
    return { added, skipped };
  };
};

/**
 * "Guardar no catálogo": the PROPOSAL pictures linked to the line (never REFERENCE ones, at most 12) are copied
 * into the new catalog item with their credits. A picture that cannot be copied is cleaned up and left out.
 */
export const createLineImageToCatalogCopier = (
  persistence: Persistence,
  stores: {
    readonly catalogStore: DocumentFileStore | null;
    readonly quoteStore: DocumentFileStore | null;
  },
): NonNullable<StaffCatalogOperationsDependencies["copyLineImages"]> => {
  const catalog = createPostgresCatalogImageRepository(persistence);
  const quotes = createPostgresQuoteImageRepository(persistence);
  return async (agencyId, source, itemId, authorization) => {
    const { catalogStore, quoteStore } = stores;
    if (catalogStore === null || quoteStore === null) return 0;
    const listed = (await quotes.listImages(agencyId, source.quoteId, authorization)) ?? [];
    const wanted = listed
      .filter((image) => image.purpose === "PROPOSAL" && image.lineId === source.lineId)
      .slice(0, CATALOG_IMAGES_MAX_PER_ITEM);
    let added = 0;
    for (const image of wanted) {
      const newId = createUuidV7();
      let storagePath: string | null = null;
      try {
        const stored = await quotes.readImage(
          agencyId,
          source.quoteId,
          asOpaqueId(image.id),
          authorization,
        );
        if (stored === null) throw new Error("source missing");
        const file = await catalogStore.put(newId, await quoteStore.read(stored.file));
        storagePath = file.storagePath;
        const outcome = await catalog.insertImage(
          agencyId,
          itemId,
          {
            id: newId,
            file,
            mime: image.mime,
            width: image.width,
            height: image.height,
            caption: image.caption,
            attribution: image.attribution,
          },
          authorization,
        );
        if (outcome !== "CREATED") throw new Error("insert refused");
        storagePath = null;
        added += 1;
      } catch {
        logSkipped("catalog_image_save_skipped");
        if (storagePath !== null) await catalogStore.remove(storagePath).catch(() => undefined);
      }
    }
    return added;
  };
};
