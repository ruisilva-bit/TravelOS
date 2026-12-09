import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  InputValidationError,
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  asOpaqueId,
  type OpaqueId,
} from "@travelos/backend-core";
import {
  createCatalogImageToQuoteCopier,
  createEncryptedFileStore,
  createPostgresStaffCatalogImageOperations,
  createPostgresStaffCatalogOperations,
  createPostgresStaffQuoteImageOperations,
  createPostgresStaffQuoteOperations,
  createShareTokenCrypto,
  type PostgresPersistence,
} from "../../packages/database/src/index.js";
import {
  createOwnerClient,
  createStaff,
  registrySessionResolver,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  PIXABAY_ATTRIBUTION,
  PNG_BYTES,
  fakeCommons,
  fakePixabay,
  seedQuoteLead,
} from "./helpers/catalog-image-fixtures.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  setupTripFixtures,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const idOf = (value: { readonly id: string | OpaqueId }): OpaqueId => asOpaqueId(String(value.id));

describe.sequential("Pixabay photos imported into quotes and catalog items over PostgreSQL", () => {
  let persistence: PostgresPersistence<Record<string, never>>;
  let catalog: ReturnType<typeof createPostgresStaffCatalogOperations>;
  let catalogImages: ReturnType<typeof createPostgresStaffCatalogImageOperations>;
  let unconfiguredImages: ReturnType<typeof createPostgresStaffCatalogImageOperations>;
  let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let quoteImages: ReturnType<typeof createPostgresStaffQuoteImageOperations>;
  let directories: string[] = [];
  let editorCookie = "";
  let lead = "";
  let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;

  beforeAll(async () => {
    await setupTripFixtures("travelos_pixabay_images");
    persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
    owner = await createOwnerClient(databaseName);
    editorCookie = (
      await createStaff(
        owner,
        sessions,
        "pixabay-editor",
        ["quote.view", "quote.edit", "quote.send", "customer.view", "trip.edit"],
        { agencyId: agencyId as string },
      )
    ).cookie;
    directories = [
      await mkdtemp(path.join(tmpdir(), "travelos-px-catalog-")),
      await mkdtemp(path.join(tmpdir(), "travelos-px-quote-")),
    ];
    const catalogStore = createEncryptedFileStore({
      directory: directories[0]!,
      key: Buffer.alloc(32, 7),
    });
    const quoteStore = createEncryptedFileStore({
      directory: directories[1]!,
      key: Buffer.alloc(32, 7),
    });
    catalog = createPostgresStaffCatalogOperations(persistence, { sessionResolver });
    const common = { sessionResolver, commons: fakeCommons };
    catalogImages = createPostgresStaffCatalogImageOperations(persistence, {
      ...common,
      fileStore: catalogStore,
      pixabay: fakePixabay,
    });
    unconfiguredImages = createPostgresStaffCatalogImageOperations(persistence, {
      ...common,
      fileStore: catalogStore,
    });
    quotes = createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      shareTokens: createShareTokenCrypto(),
      publicBaseUrl: "https://propostas.test",
      copyCatalogImages: createCatalogImageToQuoteCopier(persistence, { catalogStore, quoteStore }),
    });
    quoteImages = createPostgresStaffQuoteImageOperations(persistence, {
      ...common,
      fileStore: quoteStore,
      pixabay: fakePixabay,
    });
    lead = await seedQuoteLead();
  });

  afterAll(async () => {
    await owner?.end();
    await teardownTripFixtures();
    for (const directory of directories) await rm(directory, { recursive: true, force: true });
  });

  it("imports a Pixabay photo by id as a credited catalog picture and as a PROPOSAL picture of a quote", async () => {
    const item = await catalog.createItem(editorCookie, {
      category: "ACCOMMODATION",
      service: "Hotel Pixabay",
    });
    const itemId = idOf(item);
    const imported = await catalogImages.importFromPixabay(editorCookie, itemId, 195893);
    expect(imported).toMatchObject({ mime: "image/jpeg", attribution: PIXABAY_ATTRIBUTION });

    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      destination: "Funchal",
      startDate: "2027-03-10",
      endDate: "2027-03-17",
    });
    const quoteId = idOf(quote);
    const inQuote = await quoteImages.importFromPixabay(editorCookie, quoteId, 195893);
    expect(inQuote).toMatchObject({
      purpose: "PROPOSAL",
      isCover: false,
      lineId: null,
      attribution: PIXABAY_ATTRIBUTION,
    });

    // Reuse: the catalog item's Pixabay photo reaches the proposal with the same credit.
    const added = await quotes.addLineFromCatalog(editorCookie, quoteId, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(added).toMatchObject({ imagesAdded: 1, imagesSkipped: 0 });
    const pictures = (await quoteImages.listImages(editorCookie, quoteId))!.images;
    expect(pictures).toHaveLength(2);
    expect(pictures.map((picture) => picture.attribution)).toEqual([
      PIXABAY_ATTRIBUTION,
      PIXABAY_ATTRIBUTION,
    ]);
    const bytes = await quoteImages.readImage(editorCookie, quoteId, asOpaqueId(pictures[1]!.id));
    expect(bytes?.mime).toBe("image/jpeg");
  });

  it("refuses an id Pixabay does not know, a bad id and a missing key without storing anything", async () => {
    const itemId = idOf(
      await catalog.createItem(editorCookie, { category: "OTHER", service: "Sem fotos" }),
    );
    await expect(catalogImages.importFromPixabay(editorCookie, itemId, 7)).rejects.toBeInstanceOf(
      PixabayImportRefusedError,
    );
    for (const bad of ["195893", 0, -4, 1.5, null]) {
      await expect(
        catalogImages.importFromPixabay(editorCookie, itemId, bad),
      ).rejects.toBeInstanceOf(InputValidationError);
    }
    await expect(
      unconfiguredImages.importFromPixabay(editorCookie, itemId, 195893),
    ).rejects.toBeInstanceOf(PixabayNotConfiguredError);
    expect((await catalogImages.listImages(editorCookie, itemId))?.images).toEqual([]);
    // Unused here but kept honest: PNG bytes are still accepted by the plain upload next to the imports.
    expect(
      await catalogImages.uploadImage(editorCookie, itemId, {
        mime: "image/png",
        bytes: PNG_BYTES,
      }),
    ).toMatchObject({ attribution: null });
  });
});
