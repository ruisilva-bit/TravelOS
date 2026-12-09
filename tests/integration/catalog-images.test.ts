import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CatalogItemNotFoundError,
  QuoteImageRejectedError,
  QuoteRuleError,
  QuoteStaleError,
  StaffAuthorizationError,
  asOpaqueId,
  type OpaqueId,
  type QuoteView,
} from "@travelos/backend-core";
import {
  createCatalogImageToQuoteCopier,
  createEncryptedFileStore,
  createLineImageToCatalogCopier,
  createPostgresStaffCatalogImageOperations,
  createPostgresStaffCatalogOperations,
  createPostgresStaffQuoteImageOperations,
  createPostgresStaffQuoteOperations,
  createShareTokenCrypto,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import { createUuidV7 } from "../../packages/database/src/uuidv7.js";
import {
  createOwnerClient,
  createStaff,
  registrySessionResolver,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  queryAs,
  queryAsOwner,
  queryErrorCode,
  setupTripFixtures,
  sqlLiteral,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";
import {
  ATTRIBUTION,
  JPEG_BYTES,
  PNG_BYTES,
  fakeCommons,
  seedQuoteLead,
} from "./helpers/catalog-image-fixtures.js";

const ADMIN = "travelos_admin_api";
const agency = sqlLiteral(agencyId);
const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const idOf = (value: { readonly id: string | OpaqueId }): OpaqueId => asOpaqueId(String(value.id));

describe.sequential("catalog pictures over PostgreSQL", () => {
  let persistence: PostgresPersistence<Record<string, never>>;
  let catalog: ReturnType<typeof createPostgresStaffCatalogOperations>;
  let catalogImages: ReturnType<typeof createPostgresStaffCatalogImageOperations>;
  let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let quoteImages: ReturnType<typeof createPostgresStaffQuoteImageOperations>;
  let catalogDirectory = "";
  let quoteDirectory = "";
  let editorCookie = "";
  let viewerCookie = "";
  let lead = "";
  let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;

  const countFiles = async (directory: string): Promise<number> =>
    (await readdir(directory)).filter((name) => name.endsWith(".enc")).length;

  const newItem = async (service: string) =>
    catalog.createItem(editorCookie, { category: "ACCOMMODATION", service });
  const newQuote = async (): Promise<QuoteView> => {
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Funchal",
      startDate: "2027-03-10",
      endDate: "2027-03-17",
    });
    return quotes.getQuote(editorCookie, idOf(quote));
  };

  beforeAll(async () => {
    await setupTripFixtures("travelos_catalog_images");
    persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
    owner = await createOwnerClient(databaseName);
    editorCookie = (
      await createStaff(
        owner,
        sessions,
        "catalog-image-editor",
        ["quote.view", "quote.edit", "quote.send", "customer.view", "trip.edit"],
        { agencyId: agencyId as string },
      )
    ).cookie;
    viewerCookie = (
      await createStaff(owner, sessions, "catalog-image-viewer", ["quote.view"], {
        agencyId: agencyId as string,
      })
    ).cookie;
    catalogDirectory = await mkdtemp(path.join(tmpdir(), "travelos-catalog-images-"));
    quoteDirectory = await mkdtemp(path.join(tmpdir(), "travelos-quote-images-"));
    const catalogStore = createEncryptedFileStore({
      directory: catalogDirectory,
      key: Buffer.alloc(32, 7),
    });
    const quoteStore = createEncryptedFileStore({
      directory: quoteDirectory,
      key: Buffer.alloc(32, 7),
    });
    const stores = { catalogStore, quoteStore };
    catalog = createPostgresStaffCatalogOperations(persistence, {
      sessionResolver,
      copyLineImages: createLineImageToCatalogCopier(persistence, stores),
    });
    catalogImages = createPostgresStaffCatalogImageOperations(persistence, {
      sessionResolver,
      fileStore: catalogStore,
      commons: fakeCommons,
    });
    quotes = createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      shareTokens: createShareTokenCrypto(),
      publicBaseUrl: "https://propostas.test",
      copyCatalogImages: createCatalogImageToQuoteCopier(persistence, stores),
    });
    quoteImages = createPostgresStaffQuoteImageOperations(persistence, {
      sessionResolver,
      fileStore: quoteStore,
      commons: fakeCommons,
    });
    lead = await seedQuoteLead();
  });

  afterAll(async () => {
    await owner?.end();
    await teardownTripFixtures();
    for (const directory of [catalogDirectory, quoteDirectory]) {
      if (directory !== "") await rm(directory, { recursive: true, force: true });
    }
  });

  it("uploads by content, lists, patches with a lock, deletes the file, and keeps pictures when the item is archived", async () => {
    const item = await newItem("Hotel Galo");
    const itemId = idOf(item);
    expect(item).toMatchObject({ imageCount: 0, firstImageId: null });

    const png = await catalogImages.uploadImage(editorCookie, itemId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    expect(png).toMatchObject({
      mime: "image/png",
      width: 1,
      height: 1,
      caption: null,
      position: 0,
    });
    const jpeg = await catalogImages.uploadImage(editorCookie, itemId, {
      mime: null,
      bytes: JPEG_BYTES,
    });
    expect(jpeg).toMatchObject({ mime: "image/jpeg", position: 1 });
    await expect(
      catalogImages.uploadImage(editorCookie, itemId, { mime: "image/jpeg", bytes: PNG_BYTES }),
    ).rejects.toMatchObject({ reason: "TYPE_MISMATCH" });
    await expect(
      catalogImages.uploadImage(editorCookie, itemId, {
        mime: null,
        bytes: Buffer.from("GIF89a nope"),
      }),
    ).rejects.toBeInstanceOf(QuoteImageRejectedError);
    expect(await countFiles(catalogDirectory)).toBe(2);

    const read = await catalogImages.readImage(editorCookie, itemId, asOpaqueId(png!.id));
    expect(Buffer.from(read!.bytes).equals(PNG_BYTES)).toBe(true);
    expect((await catalogImages.listImages(viewerCookie, itemId))?.images).toHaveLength(2);
    await expect(
      catalogImages.uploadImage(viewerCookie, itemId, { mime: "image/png", bytes: PNG_BYTES }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    expect(
      await queryErrorCode(() =>
        queryAs(
          ADMIN,
          `INSERT INTO "sales"."catalog_image" ("id") VALUES ('${createUuidV7()}'::uuid)`,
        ),
      ),
    ).toBe("42501");

    const captioned = await catalogImages.updateImage(editorCookie, itemId, asOpaqueId(png!.id), {
      expectedLockVersion: 0n,
      patch: { caption: "Fachada", position: 1 },
    });
    expect(captioned).toMatchObject({ caption: "Fachada", position: 1, lockVersion: 1n });
    await expect(
      catalogImages.updateImage(editorCookie, itemId, asOpaqueId(png!.id), {
        expectedLockVersion: 0n,
        patch: { caption: "Antiga" },
      }),
    ).rejects.toBeInstanceOf(QuoteStaleError);

    await catalogImages.updateImage(editorCookie, itemId, asOpaqueId(jpeg!.id), {
      expectedLockVersion: 0n,
      patch: { position: 0 },
    });

    // The list of the catalog shows how many pictures an item has and which one is first.
    const listed = (
      await catalog.listItems(editorCookie, { q: "Galo", category: null, limit: 10 })
    )[0];
    expect(listed).toMatchObject({ imageCount: 2, firstImageId: jpeg!.id });

    // Archiving the item keeps its pictures.
    await catalog.archiveItem(editorCookie, itemId, item.lockVersion);
    expect((await catalogImages.listImages(editorCookie, itemId))?.images).toHaveLength(2);

    await expect(
      catalogImages.deleteImage(editorCookie, itemId, asOpaqueId(png!.id), 0n),
    ).rejects.toBeInstanceOf(QuoteStaleError);
    await catalogImages.deleteImage(editorCookie, itemId, asOpaqueId(png!.id));
    expect(await countFiles(catalogDirectory)).toBe(1);
    expect((await catalogImages.listImages(editorCookie, itemId))?.images).toHaveLength(1);
    expect(await catalogImages.listImages(editorCookie, asOpaqueId(createUuidV7()))).toBeNull();
  });

  it("refuses the thirteenth picture and leaves no file behind; credits of an imported picture are kept", async () => {
    const itemId = idOf(await newItem("Hotel Doze"));
    const before = await countFiles(catalogDirectory);
    for (let index = 0; index < 12; index += 1) {
      await catalogImages.uploadImage(editorCookie, itemId, {
        mime: "image/png",
        bytes: PNG_BYTES,
      });
    }
    await expect(
      catalogImages.uploadImage(editorCookie, itemId, { mime: "image/png", bytes: PNG_BYTES }),
    ).rejects.toMatchObject({ code: "TOO_MANY_IMAGES" });
    await expect(
      catalogImages.importFromCommons(editorCookie, itemId, "File:Castelo.png"),
    ).rejects.toBeInstanceOf(QuoteRuleError);
    expect(await countFiles(catalogDirectory)).toBe(before + 12);

    const other = idOf(await newItem("Hotel Castelo"));
    const imported = await catalogImages.importFromCommons(editorCookie, other, "File:Castelo.png");
    expect(imported).toMatchObject({ attribution: ATTRIBUTION });
  });

  it("copies the pictures of an item into the quote as PROPOSAL pictures linked to the new line, and reports the ones that do not fit", async () => {
    const itemId = idOf(await newItem("Hotel Copia"));
    await catalogImages.importFromCommons(editorCookie, itemId, "File:Castelo.png");
    const second = await catalogImages.uploadImage(editorCookie, itemId, {
      mime: "image/jpeg",
      bytes: JPEG_BYTES,
    });
    await catalogImages.updateImage(editorCookie, itemId, asOpaqueId(second!.id), {
      expectedLockVersion: 0n,
      patch: { caption: "Piscina" },
    });
    const view = await newQuote();
    const quoteId = idOf(view.quote);

    const filesBefore = await countFiles(quoteDirectory);
    const added = await quotes.addLineFromCatalog(editorCookie, quoteId, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(added).toMatchObject({ imagesAdded: 2, imagesSkipped: 0 });
    const lineId = added.lines.find((line) => line.service === "Hotel Copia")!.id;
    const listed = (await quoteImages.listImages(editorCookie, quoteId))!.images;
    expect(listed).toHaveLength(2);
    expect(listed).toEqual([
      expect.objectContaining({
        purpose: "PROPOSAL",
        lineId,
        attribution: ATTRIBUTION,
        isCover: false,
      }),
      expect.objectContaining({
        purpose: "PROPOSAL",
        lineId,
        caption: "Piscina",
        attribution: null,
      }),
    ]);
    const bytes = await quoteImages.readImage(editorCookie, quoteId, asOpaqueId(listed[0]!.id));
    expect(Buffer.from(bytes!.bytes).equals(PNG_BYTES)).toBe(true);
    expect(await countFiles(quoteDirectory)).toBe(filesBefore + 2);

    // Picking the item into an existing line copies the pictures again, linked to that line.
    const manual = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Linha manual",
        netSupplierMinor: 1000n,
        recommendedMinor: 2000n,
      },
    });
    const manualId = manual.lines.find((line) => line.service === "Linha manual")!.id;
    expect(
      await quotes.addCatalogImagesToLine(editorCookie, quoteId, {
        lineId: manualId,
        catalogItemId: itemId,
      }),
    ).toEqual({ imagesAdded: 2, imagesSkipped: 0, imagesUnavailable: false });
    await expect(
      quotes.addCatalogImagesToLine(editorCookie, quoteId, {
        lineId: manualId,
        catalogItemId: asOpaqueId(createUuidV7()),
      }),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    expect((await quoteImages.listImages(editorCookie, quoteId))!.images).toHaveLength(4);

    // A quote with 59 pictures takes one more and skips the other: the line is made anyway.
    const fullQuote = idOf(await newQuote().then((entry) => entry.quote));
    await queryAsOwner(
      `INSERT INTO "sales"."quote_image" ("id", "agencyId", "quoteId", "storagePath", mime, "sizeBytes", sha256,
                                         "encryptionIv", "authTag", position)
       SELECT gen_random_uuid(), ${agency}::uuid, '${fullQuote}'::uuid, gen_random_uuid()::text || '.enc',
              'image/png', 1, repeat('a', 64), decode(repeat('00', 12), 'hex'), decode(repeat('00', 16), 'hex'), n
         FROM generate_series(0, 58) AS n`,
    );
    const crowded = await quotes.addLineFromCatalog(editorCookie, fullQuote, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(crowded).toMatchObject({ imagesAdded: 1, imagesSkipped: 1 });
    expect(crowded.lines.some((line) => line.service === "Hotel Copia")).toBe(true);
    expect(await countFiles(quoteDirectory)).toBe(filesBefore + 2 + 2 + 1);
  });

  it("saves the PROPOSAL pictures of a line into the catalog, never the REFERENCE ones or those of another line", async () => {
    const view = await newQuote();
    const quoteId = idOf(view.quote);
    const withLines = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Guardar",
        netSupplierMinor: 5000n,
        recommendedMinor: 6000n,
      },
    });
    const lineId = idOf(withLines.lines.find((line) => line.service === "Hotel Guardar")!);
    const otherView = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "OTHER",
        service: "Outra linha",
        netSupplierMinor: 100n,
        recommendedMinor: 200n,
      },
    });
    const otherId = String(otherView.lines.find((line) => line.service === "Outra linha")!.id);

    const upload = async (
      purpose: "PROPOSAL" | "REFERENCE",
      line: string | null,
      caption: string,
    ) => {
      const created = await quoteImages.uploadImage(editorCookie, quoteId, {
        mime: "image/png",
        bytes: PNG_BYTES,
      });
      await quoteImages.updateImage(editorCookie, quoteId, asOpaqueId(created!.id), {
        expectedLockVersion: 0n,
        patch: { purpose, lineId: line, caption },
      });
    };
    await upload("PROPOSAL", String(lineId), "Quarto");
    await upload("REFERENCE", String(lineId), "Print interno");
    await upload("PROPOSAL", otherId, "De outra linha");
    const credited = await quoteImages.importFromCommons(editorCookie, quoteId, "File:Castelo.png");
    await quoteImages.updateImage(editorCookie, quoteId, asOpaqueId(credited!.id), {
      expectedLockVersion: credited!.lockVersion,
      patch: { lineId: String(lineId) },
    });

    const saved = await catalog.saveLineToCatalog(editorCookie, quoteId, lineId);
    expect(saved).toMatchObject({ service: "Hotel Guardar", imageCount: 2 });
    const copied = (await catalogImages.listImages(editorCookie, idOf(saved)))!.images;
    expect(copied.map((image) => image.caption)).toEqual(["Quarto", null]);
    expect(copied[1]).toMatchObject({ attribution: ATTRIBUTION });
    expect(copied.map((image) => image.caption)).not.toContain("Print interno");
  });
});
