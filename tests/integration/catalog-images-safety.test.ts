import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CatalogItemNotFoundError, asOpaqueId, type OpaqueId } from "@travelos/backend-core";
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
import { PNG_BYTES, fakeCommons, seedQuoteLead } from "./helpers/catalog-image-fixtures.js";
import {
  agencyId,
  databaseName,
  persistence as tripFixturePersistence,
  setupTripFixtures,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

const otherAgencyId = "019b0000-0000-7000-8000-000000000077";
const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const idOf = (value: { readonly id: string | OpaqueId }): OpaqueId => asOpaqueId(String(value.id));
const PERMISSIONS = ["quote.view", "quote.edit", "quote.send", "customer.view", "trip.edit"];

describe.sequential("catalog pictures: safe copy, no duplicates, agency isolation", () => {
  let persistence: PostgresPersistence<Record<string, never>>;
  let catalog: ReturnType<typeof createPostgresStaffCatalogOperations>;
  let catalogImages: ReturnType<typeof createPostgresStaffCatalogImageOperations>;
  let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let quoteImages: ReturnType<typeof createPostgresStaffQuoteImageOperations>;
  let brokenQuotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let noStoreQuotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let directories: string[] = [];
  let editorCookie = "";
  let otherCookie = "";
  let lead = "";
  let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;

  const quotesFor = (
    copy: Parameters<typeof createPostgresStaffQuoteOperations>[1]["copyCatalogImages"],
  ) =>
    createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      shareTokens: createShareTokenCrypto(),
      publicBaseUrl: "https://propostas.test",
      ...(copy === undefined ? {} : { copyCatalogImages: copy }),
    });
  const newQuote = async (): Promise<OpaqueId> =>
    idOf(
      await quotes.createQuote(editorCookie, asOpaqueId(lead), {
        destination: "Funchal",
        startDate: "2027-03-10",
        endDate: "2027-03-17",
      }),
    );

  beforeAll(async () => {
    await setupTripFixtures("travelos_catalog_images_safety");
    persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
    owner = await createOwnerClient(databaseName);
    // A second Agency exists only in this disposable database, to prove isolation.
    await owner.query('DROP INDEX "organization"."agency_single_root_idx"');
    await owner.query(
      `INSERT INTO organization.agency (id, "bootstrapReference", slug) VALUES ($1::uuid, 'ci-other', 'ci-other')`,
      [otherAgencyId],
    );
    editorCookie = (
      await createStaff(owner, sessions, "safety-editor", PERMISSIONS, {
        agencyId: agencyId as string,
      })
    ).cookie;
    otherCookie = (
      await createStaff(owner, sessions, "safety-other", PERMISSIONS, { agencyId: otherAgencyId })
    ).cookie;
    directories = [
      await mkdtemp(path.join(tmpdir(), "travelos-safety-catalog-")),
      await mkdtemp(path.join(tmpdir(), "travelos-safety-quote-")),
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
    catalogImages = createPostgresStaffCatalogImageOperations(persistence, {
      sessionResolver,
      fileStore: catalogStore,
      commons: fakeCommons,
    });
    quoteImages = createPostgresStaffQuoteImageOperations(persistence, {
      sessionResolver,
      fileStore: quoteStore,
      commons: fakeCommons,
    });
    quotes = quotesFor(createCatalogImageToQuoteCopier(persistence, { catalogStore, quoteStore }));
    brokenQuotes = quotesFor(async () => {
      throw new Error("disk full");
    });
    noStoreQuotes = quotesFor(
      createCatalogImageToQuoteCopier(persistence, { catalogStore: null, quoteStore }),
    );
    lead = await seedQuoteLead();
  });

  afterAll(async () => {
    await owner?.end();
    await teardownTripFixtures();
    for (const directory of directories) await rm(directory, { recursive: true, force: true });
  });

  it("does not copy the same picture twice into the same line, and a failed copy never fails the line", async () => {
    const itemId = idOf(
      await catalog.createItem(editorCookie, { category: "ACCOMMODATION", service: "Hotel Dedup" }),
    );
    await catalogImages.uploadImage(editorCookie, itemId, { mime: "image/png", bytes: PNG_BYTES });
    const quoteId = await newQuote();
    const first = await quotes.addLineFromCatalog(editorCookie, quoteId, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(first).toMatchObject({ imagesAdded: 1, imagesSkipped: 0, imagesUnavailable: false });
    const lineId = first.lines.find((line) => line.service === "Hotel Dedup")!.id;
    // Picking the same item again into that line adds nothing and reports nothing as skipped.
    expect(
      await quotes.addCatalogImagesToLine(editorCookie, quoteId, { lineId, catalogItemId: itemId }),
    ).toEqual({ imagesAdded: 0, imagesSkipped: 0, imagesUnavailable: false });
    expect((await quoteImages.listImages(editorCookie, quoteId))!.images).toHaveLength(1);

    // A copy that throws leaves the line made and says "unavailable" (not the 60 cap).
    const broken = await brokenQuotes.addLineFromCatalog(editorCookie, quoteId, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(broken).toMatchObject({ imagesAdded: 0, imagesSkipped: 0, imagesUnavailable: true });
    expect(broken.lines.filter((line) => line.service === "Hotel Dedup")).toHaveLength(2);
    // The same when the catalog picture store is missing.
    const noStore = await noStoreQuotes.addLineFromCatalog(editorCookie, quoteId, {
      catalogItemId: itemId,
      section: "BASE",
    });
    expect(noStore).toMatchObject({ imagesAdded: 0, imagesSkipped: 0, imagesUnavailable: true });
    expect(noStore.lines.filter((line) => line.service === "Hotel Dedup")).toHaveLength(3);
    expect((await quoteImages.listImages(editorCookie, quoteId))!.images).toHaveLength(1);
  });

  it("keeps the pictures of one Agency invisible and untouchable for another", async () => {
    const itemId = idOf(
      await catalog.createItem(editorCookie, { category: "OTHER", service: "Item privado" }),
    );
    const picture = await catalogImages.uploadImage(editorCookie, itemId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    const imageId = asOpaqueId(picture!.id);

    expect(await catalogImages.listImages(otherCookie, itemId)).toBeNull();
    expect(await catalogImages.readImage(otherCookie, itemId, imageId)).toBeNull();
    expect(
      await catalogImages.uploadImage(otherCookie, itemId, { mime: "image/png", bytes: PNG_BYTES }),
    ).toBeNull();
    await expect(
      catalogImages.updateImage(otherCookie, itemId, imageId, {
        expectedLockVersion: 0n,
        patch: { caption: "Invasor" },
      }),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    await expect(
      catalogImages.deleteImage(otherCookie, itemId, imageId, 0n),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);
    expect(
      (await catalog.listItems(otherCookie, { q: "privado", category: null, limit: 10 })).length,
    ).toBe(0);
    // Nothing changed for the owner of the item.
    expect((await catalogImages.listImages(editorCookie, itemId))!.images).toMatchObject([
      { id: picture!.id, caption: null, lockVersion: 0n },
    ]);
  });
});
