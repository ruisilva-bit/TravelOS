import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  InputValidationError,
  QuoteImageRejectedError,
  QuoteNotFoundError,
  QuoteRuleError,
  QuoteStaleError,
  StaffAuthorizationError,
  asOpaqueId,
  type OpaqueId,
  type QuoteImageRecord,
  type QuoteView,
} from "@travelos/backend-core";
import {
  createEncryptedFileStore,
  createQuoteImageCopier,
  createPostgresPublicQuoteImageOperations,
  createPostgresPublicQuoteOperations,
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

const ADMIN = "travelos_admin_api";
const agency = sqlLiteral(agencyId);

/** A 1 x 1 PNG (valid header, IHDR gives the size). */
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const JPEG_BYTES = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x1a, 0x00, 0x00, 0x00]),
  Buffer.from("WEBPVP8 "),
  Buffer.from([0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
]);

const seedCustomer = async (displayName: string): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
     VALUES ('${id}'::uuid, ${agency}::uuid, ${sqlLiteral(displayName)})`,
  );
  return id;
};

const seedLead = async (customerId: string): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                 "state", "lockVersion", "customerId")
     VALUES ('${id}'::uuid, ${agency}::uuid, 'WEBSITE', 'Joana', 'Imagens', 'OPEN', 1, '${customerId}'::uuid)`,
  );
  return id;
};

const seedPrimaryPerson = async (customerId: string): Promise<void> => {
  const personId = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."person" ("id", "agencyId", "givenName", "familyName")
     VALUES ('${personId}'::uuid, ${agency}::uuid, 'Joana', 'Imagens')`,
  );
  await queryAsOwner(
    `INSERT INTO "crm"."customer_person" ("agencyId", "customerId", "personId", "role", "isPrimary")
     VALUES (${agency}::uuid, '${customerId}'::uuid, '${personId}'::uuid, 'PRIMARY_CONTACT', true)`,
  );
};

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
/** Commons is never reached from these tests (no network): the import source refuses every title. */
const noCommons = {
  resolve: async () => null,
  download: async () => new Uint8Array(),
};
const shareTokens = createShareTokenCrypto();
const idOf = (value: { readonly id: string | OpaqueId }): OpaqueId => asOpaqueId(String(value.id));

/** The header PATCH carries every field; this copies the stored header and overrides the given ones. */
const headerPatchOf = (view: QuoteView, overrides: Record<string, unknown>) => {
  const quote = view.quote;
  return {
    title: quote.title,
    proposalTitle: quote.proposalTitle,
    destination: quote.destination,
    startDate: quote.startDate,
    endDate: quote.endDate,
    adults: quote.adults,
    children: quote.children,
    validUntil: quote.validUntil,
    pvpOverrideMinor: null,
    targetMarginBp: quote.targetMarginBp,
    agencyNetShareBp: quote.agencyNetShareBp,
    depositBp: quote.depositBp,
    balanceDueDays: quote.balanceDueDays,
    heroImageUrl: quote.heroImageUrl,
    intro: quote.intro,
    internalNotes: quote.internalNotes,
    excludedItems: quote.excludedItems,
    ...overrides,
  };
};

describe.sequential("quote pictures and the proposal title over PostgreSQL", () => {
  let persistence: PostgresPersistence<Record<string, never>>;
  let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let publicQuotes: ReturnType<typeof createPostgresPublicQuoteOperations>;
  let images: ReturnType<typeof createPostgresStaffQuoteImageOperations>;
  let publicImages: ReturnType<typeof createPostgresPublicQuoteImageOperations>;
  let imageDirectory = "";
  let editorCookie = "";
  let viewerCookie = "";
  let lead = "";
  let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;

  const newQuote = async (leadId: string): Promise<QuoteView> => {
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(leadId), {
      destination: "Funchal",
      startDate: "2027-03-10",
      endDate: "2027-03-17",
    });
    const view = await quotes.getQuote(editorCookie, idOf(quote));
    return view;
  };

  const countStoredFiles = async (): Promise<number> =>
    (await readdir(imageDirectory)).filter((name) => name.endsWith(".enc")).length;

  beforeAll(async () => {
    await setupTripFixtures("travelos_quote_images");
    persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
    owner = await createOwnerClient(databaseName);
    const editor = await createStaff(
      owner,
      sessions,
      "quote-image-editor",
      ["quote.view", "quote.edit", "quote.send", "customer.view", "trip.edit"],
      { agencyId: agencyId as string },
    );
    editorCookie = editor.cookie;
    const viewer = await createStaff(owner, sessions, "quote-image-viewer", ["quote.view"], {
      agencyId: agencyId as string,
    });
    viewerCookie = viewer.cookie;
    imageDirectory = await mkdtemp(path.join(tmpdir(), "travelos-quote-images-"));
    const fileStore = createEncryptedFileStore({
      directory: imageDirectory,
      key: Buffer.alloc(32, 7),
    });
    quotes = createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      shareTokens,
      publicBaseUrl: "https://propostas.test",
      copyProposalImages: createQuoteImageCopier(persistence, fileStore),
    });
    publicQuotes = createPostgresPublicQuoteOperations(persistence, shareTokens);
    images = createPostgresStaffQuoteImageOperations(persistence, {
      sessionResolver,
      fileStore,
      commons: noCommons,
    });
    publicImages = createPostgresPublicQuoteImageOperations(persistence, { fileStore });
    const customer = await seedCustomer("Joana Imagens");
    await seedPrimaryPerson(customer);
    lead = await seedLead(customer);
  });

  afterAll(async () => {
    await owner?.end();
    await teardownTripFixtures();
    if (imageDirectory !== "") await rm(imageDirectory, { recursive: true, force: true });
  });

  it("stores pictures by content, refuses fake or oversized files and lists them", async () => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);

    const png = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    expect(png).toMatchObject({
      mime: "image/png",
      width: 1,
      height: 1,
      purpose: "REFERENCE",
      isCover: false,
      lineId: null,
      caption: null,
      lockVersion: 0n,
    });
    expect(
      await images.uploadImage(editorCookie, quoteId, { mime: null, bytes: JPEG_BYTES }),
    ).toMatchObject({ mime: "image/jpeg" });
    expect(
      await images.uploadImage(editorCookie, quoteId, { mime: "image/webp", bytes: WEBP_BYTES }),
    ).toMatchObject({ mime: "image/webp" });

    const fake = Buffer.from("GIF89a not a picture we accept");
    await expect(
      images.uploadImage(editorCookie, quoteId, { mime: "image/png", bytes: fake }),
    ).rejects.toMatchObject({ reason: "UNSUPPORTED_TYPE" });
    await expect(
      images.uploadImage(editorCookie, quoteId, { mime: "image/jpeg", bytes: PNG_BYTES }),
    ).rejects.toMatchObject({ reason: "TYPE_MISMATCH" });
    const oversized = Buffer.concat([PNG_BYTES, Buffer.alloc(10 * 1024 * 1024)]);
    await expect(
      images.uploadImage(editorCookie, quoteId, { mime: "image/png", bytes: oversized }),
    ).rejects.toBeInstanceOf(QuoteImageRejectedError);
    await expect(
      images.uploadImage(editorCookie, quoteId, { mime: "image/png", bytes: Buffer.alloc(0) }),
    ).rejects.toMatchObject({ reason: "EMPTY" });

    // Refused files leave nothing behind: only the three accepted pictures are on disk.
    expect(await countStoredFiles()).toBe(3);

    const listing = await images.listImages(editorCookie, quoteId);
    expect(listing?.images.map((image) => image.mime)).toEqual([
      "image/png",
      "image/jpeg",
      "image/webp",
    ]);
    const content = await images.readImage(editorCookie, quoteId, asOpaqueId(png!.id));
    expect(content?.mime).toBe("image/png");
    expect(Buffer.from(content!.bytes).equals(PNG_BYTES)).toBe(true);

    // A viewer reads, never writes.
    const viewerListing = await images.listImages(viewerCookie, quoteId);
    expect(viewerListing?.images).toHaveLength(3);
    await expect(
      images.uploadImage(viewerCookie, quoteId, { mime: "image/png", bytes: PNG_BYTES }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    // The API can not write the table directly: only the CAS functions do.
    expect(
      await queryErrorCode(() =>
        queryAs(
          ADMIN,
          `INSERT INTO "sales"."quote_image" ("id") VALUES ('${createUuidV7()}'::uuid)`,
        ),
      ),
    ).toBe("42501");
  });

  it("patches purpose, line, cover and caption with a per-picture lock and removes the file on delete", async () => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const line = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Estrela",
        netSupplierMinor: 72000n,
        recommendedMinor: 92000n,
      },
    });
    const lineId = line.lines.find((entry) => entry.service === "Hotel Estrela")!.id;
    const picture = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    const imageId = asOpaqueId(picture!.id);

    await expect(
      images.updateImage(editorCookie, quoteId, imageId, {
        expectedLockVersion: 0n,
        patch: { purpose: "REFERENCE", isCover: true },
      }),
    ).rejects.toBeInstanceOf(InputValidationError);

    const proposal = await images.updateImage(editorCookie, quoteId, imageId, {
      expectedLockVersion: 0n,
      patch: {
        purpose: "PROPOSAL",
        isCover: true,
        caption: "Vista do hotel",
        lineId: String(lineId),
        position: 0,
      },
    });
    expect(proposal).toMatchObject({
      purpose: "PROPOSAL",
      isCover: true,
      caption: "Vista do hotel",
      lineId: String(lineId),
      lockVersion: 1n,
    });
    await expect(
      images.updateImage(editorCookie, quoteId, imageId, {
        expectedLockVersion: 0n,
        patch: { caption: "Versão antiga" },
      }),
    ).rejects.toBeInstanceOf(QuoteStaleError);

    await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "OTHER",
        service: "Visita",
        netSupplierMinor: 1000n,
        recommendedMinor: 2000n,
      },
    });
    await expect(
      images.updateImage(editorCookie, quoteId, imageId, {
        expectedLockVersion: 1n,
        patch: { lineId: "0198c9a0-0000-7000-8000-000000000000" },
      }),
    ).rejects.toBeInstanceOf(QuoteRuleError);

    // Only one cover: a second cover takes the place of the first.
    const second = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/jpeg",
      bytes: JPEG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(second!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL", isCover: true },
    });
    const covers = (await images.listImages(editorCookie, quoteId))!.images.filter(
      (image: QuoteImageRecord) => image.isCover,
    );
    expect(covers.map((image) => image.id)).toEqual([second!.id]);

    const before = await countStoredFiles();
    await images.deleteImage(editorCookie, quoteId, imageId);
    expect(await countStoredFiles()).toBe(before - 1);
    const remaining = (await images.listImages(editorCookie, quoteId))!.images;
    expect(remaining.map((image) => image.id)).not.toContain(picture!.id);
    await expect(images.readImage(editorCookie, quoteId, imageId)).resolves.toBeNull();
  });

  it("refuses the sixty-first picture of a quote and keeps the count at sixty", async () => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const before = await countStoredFiles();
    for (let index = 0; index < 60; index += 1) {
      await images.uploadImage(editorCookie, quoteId, { mime: "image/png", bytes: PNG_BYTES });
    }
    expect(await countStoredFiles()).toBe(before + 60);
    await expect(
      images.uploadImage(editorCookie, quoteId, { mime: "image/png", bytes: PNG_BYTES }),
    ).rejects.toMatchObject({ code: "TOO_MANY_IMAGES" });
    expect(await countStoredFiles()).toBe(before + 60);
    expect((await images.listImages(editorCookie, quoteId))!.images).toHaveLength(60);
  });

  it("puts only PROPOSAL pictures and the proposal title in the snapshot, and serves only those on the token route", async () => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const priced = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Mar",
        location: "Funchal",
        netSupplierMinor: 60000n,
        recommendedMinor: 80000n,
      },
    });
    const hotel = priced.lines.find((line) => line.service === "Hotel Mar")!;
    const header = await quotes.updateQuote(editorCookie, quoteId, {
      expectedLockVersion: priced.quote.lockVersion,
      patch: headerPatchOf(priced, { proposalTitle: "Estadia em Funchal para a Joana" }),
    });
    const withPrice = await quotes.applyTargetMargin(editorCookie, quoteId, {
      lineIds: null,
      rounding: "EURO",
    });
    expect(withPrice.quote.proposalTitle).toBe("Estadia em Funchal para a Joana");
    expect(header.quote.proposalTitle).toBe("Estadia em Funchal para a Joana");

    const cover = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(cover!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL", isCover: true, caption: "Capa" },
    });
    const roomPicture = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(roomPicture!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL", lineId: hotel.id, caption: "Quarto duplo" },
    });
    // The internal print: never leaves the agency, even with a caption that says so.
    const internal = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(internal!.id), {
      expectedLockVersion: 0n,
      patch: { caption: "SEGREDO print interno", lineId: hotel.id },
    });

    const preview = await quotes.previewQuote(editorCookie, quoteId);
    expect(preview.payload.quote.title).toBe("Estadia em Funchal para a Joana");
    expect(preview.payload.quote.coverImage).toEqual({ imageId: cover!.id, caption: "Capa" });
    expect(preview.payload.accommodations[0]?.images).toEqual([
      { imageId: roomPicture!.id, caption: "Quarto duplo" },
    ]);
    expect(JSON.stringify(preview.payload)).not.toContain("SEGREDO");
    expect(JSON.stringify(preview.payload)).not.toContain(internal!.id);

    const sent = await quotes.sendQuote(editorCookie, quoteId, {
      expectedLockVersion: withPrice.quote.lockVersion,
      expiresAt: null,
    });
    const shown = await publicQuotes.readPublicQuote(sent.token, "2027-01-01");
    expect(JSON.stringify(shown.payload)).not.toContain("SEGREDO");
    expect(JSON.stringify(shown.payload)).not.toContain(internal!.id);

    // The link serves the snapshot's PROPOSAL pictures, and nothing else.
    const coverBytes = await publicImages.readPublicImage(sent.token, cover!.id);
    expect(Buffer.from(coverBytes.bytes).equals(PNG_BYTES)).toBe(true);
    expect(coverBytes.mime).toBe("image/png");
    await expect(publicImages.readPublicImage(sent.token, roomPicture!.id)).resolves.toBeDefined();
    await expect(publicImages.readPublicImage(sent.token, internal!.id)).rejects.toBeInstanceOf(
      QuoteNotFoundError,
    );
    await expect(
      publicImages.readPublicImage(sent.token, "0198c9a0-0000-7000-8000-000000000000"),
    ).rejects.toBeInstanceOf(QuoteNotFoundError);
    await expect(publicImages.readPublicImage("not-a-token", cover!.id)).rejects.toBeInstanceOf(
      QuoteNotFoundError,
    );

    // A picture that becomes PROPOSAL after the send is not in the frozen snapshot: the link does not serve it.
    const late = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(late!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL" },
    });
    await expect(publicImages.readPublicImage(sent.token, late!.id)).rejects.toBeInstanceOf(
      QuoteNotFoundError,
    );
  });

  it("duplicate copies the proposal title and the PROPOSAL pictures (new files, lines remapped), never the REFERENCE ones; templates keep only the title", async () => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const priced = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: { category: "ACCOMMODATION", service: "Hotel Copia", pvpMinor: 50000n },
    });
    const hotel = priced.lines.find((line) => line.service === "Hotel Copia")!;
    const titled = await quotes.updateQuote(editorCookie, quoteId, {
      expectedLockVersion: priced.quote.lockVersion,
      patch: headerPatchOf(priced, { proposalTitle: "Título para o cliente" }),
    });
    const pictures: QuoteImageRecord[] = [];
    for (const patch of [
      { purpose: "PROPOSAL", isCover: true, caption: "Capa copiada" },
      { purpose: "PROPOSAL", lineId: hotel.id, caption: "Quarto copiado" },
      { caption: "REFERENCIA interna" },
    ]) {
      const created = await images.uploadImage(editorCookie, quoteId, {
        mime: "image/png",
        bytes: PNG_BYTES,
      });
      pictures.push(
        await images.updateImage(editorCookie, quoteId, asOpaqueId(created!.id), {
          expectedLockVersion: 0n,
          patch,
        }),
      );
    }
    const filesBefore = await countStoredFiles();
    const copy = await quotes.duplicateQuote(editorCookie, quoteId, { leadId: null });
    expect(copy.quote.proposalTitle).toBe("Título para o cliente");
    const copied = (await images.listImages(editorCookie, idOf(copy.quote)))!.images;
    expect(copied.map((image) => image.caption).sort()).toEqual(["Capa copiada", "Quarto copiado"]);
    expect(copied.find((image) => image.isCover)?.caption).toBe("Capa copiada");
    const copiedRoom = copied.find((image) => image.caption === "Quarto copiado")!;
    const copiedHotel = copy.lines.find((line) => line.service === "Hotel Copia")!;
    expect(copiedRoom.lineId).toBe(copiedHotel.id);
    expect(copiedRoom.purpose).toBe("PROPOSAL");
    expect(copied.some((image) => pictures.some((original) => original.id === image.id))).toBe(
      false,
    );
    expect(await countStoredFiles()).toBe(filesBefore + 2);
    const bytes = await images.readImage(editorCookie, idOf(copy.quote), asOpaqueId(copied[0]!.id));
    expect(Buffer.from(bytes!.bytes).equals(PNG_BYTES)).toBe(true);

    // A template carries the title but no pictures.
    const template = await quotes.saveAsTemplate(editorCookie, quoteId, {
      name: "Modelo com título",
    });
    const fromTemplate = await quotes.createQuoteFromTemplate(editorCookie, {
      templateId: template.id,
      leadId: asOpaqueId(lead),
    });
    expect(fromTemplate.quote.proposalTitle).toBe("Título para o cliente");
    expect((await images.listImages(editorCookie, idOf(fromTemplate.quote)))!.images).toEqual([]);
    expect(titled.quote.proposalTitle).toBe("Título para o cliente");
  });

  /** A sent quote with one PROPOSAL cover; returns the pieces the tests below need. */
  const sentWithCover = async (expiresAt: string | null = null) => {
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const priced = await quotes.addLine(editorCookie, quoteId, {
      section: "BASE",
      line: { category: "ACCOMMODATION", service: "Hotel Ligacao", pvpMinor: 50000n },
    });
    const created = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    const cover = await images.updateImage(editorCookie, quoteId, asOpaqueId(created!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL", isCover: true, caption: "Capa" },
    });
    const sent = await quotes.sendQuote(editorCookie, quoteId, {
      expectedLockVersion: priced.quote.lockVersion,
      expiresAt,
    });
    return { quoteId, cover, sent };
  };

  it("stops serving pictures when the link is revoked or expired", async () => {
    const live = await sentWithCover();
    await expect(
      publicImages.readPublicImage(live.sent.token, live.cover.id),
    ).resolves.toBeDefined();
    await queryAsOwner(
      `UPDATE "sales"."quote_share_link" SET "revokedAt" = now() WHERE "quoteId" = '${live.quoteId}'::uuid`,
    );
    await expect(
      publicImages.readPublicImage(live.sent.token, live.cover.id),
    ).rejects.toBeInstanceOf(QuoteNotFoundError);

    const soon = await sentWithCover(new Date(Date.now() + 1_500).toISOString());
    await expect(
      publicImages.readPublicImage(soon.sent.token, soon.cover.id),
    ).resolves.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    await expect(
      publicImages.readPublicImage(soon.sent.token, soon.cover.id),
    ).rejects.toBeInstanceOf(QuoteNotFoundError);

    // The pictures of another quote are never served through this link.
    const other = await sentWithCover();
    await expect(
      publicImages.readPublicImage(other.sent.token, live.cover.id),
    ).rejects.toBeInstanceOf(QuoteNotFoundError);
  });

  it("takes the cover away when a picture leaves the proposal, and deletes with a compare-and-set", async () => {
    const { quoteId, cover } = await sentWithCover();
    const back = await images.updateImage(editorCookie, quoteId, asOpaqueId(cover.id), {
      expectedLockVersion: cover.lockVersion,
      patch: { purpose: "REFERENCE" },
    });
    expect(back).toMatchObject({ purpose: "REFERENCE", isCover: false });
    await expect(
      images.updateImage(editorCookie, quoteId, asOpaqueId(cover.id), {
        expectedLockVersion: back.lockVersion,
        patch: { purpose: "REFERENCE", isCover: true },
      }),
    ).rejects.toBeInstanceOf(InputValidationError);
    // A client that saw an older state does not delete the newer one.
    await expect(
      images.deleteImage(editorCookie, quoteId, asOpaqueId(cover.id), cover.lockVersion),
    ).rejects.toBeInstanceOf(QuoteStaleError);
    const before = await countStoredFiles();
    await images.deleteImage(editorCookie, quoteId, asOpaqueId(cover.id), back.lockVersion);
    expect(await countStoredFiles()).toBe(before - 1);
  });

  it("duplicate counts and cleans up pictures it cannot copy, row and file", async () => {
    const { quoteId } = await sentWithCover();
    const broken = await images.uploadImage(editorCookie, quoteId, {
      mime: "image/png",
      bytes: PNG_BYTES,
    });
    await images.updateImage(editorCookie, quoteId, asOpaqueId(broken!.id), {
      expectedLockVersion: 0n,
      patch: { purpose: "PROPOSAL", caption: "FALHA-NA-COPIA" },
    });
    // From now on any update that sets this caption fails: the copy inserts the row, then cannot finish it.
    await queryAsOwner(`
      CREATE FUNCTION public.fail_copy_caption() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.caption = 'FALHA-NA-COPIA' AND NEW."quoteId" <> '${quoteId}'::uuid THEN
          RAISE EXCEPTION 'synthetic copy failure';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fail_copy_caption BEFORE UPDATE ON sales.quote_image
        FOR EACH ROW EXECUTE FUNCTION public.fail_copy_caption();
    `);
    try {
      const filesBefore = await countStoredFiles();
      const logged: string[] = [];
      const spy = vi.spyOn(console, "error").mockImplementation((line: unknown) => {
        logged.push(String(line));
      });
      const copy = await quotes.duplicateQuote(editorCookie, quoteId, { leadId: null });
      spy.mockRestore();
      expect(copy.imagesSkipped).toBe(1);
      const copied = (await images.listImages(editorCookie, idOf(copy.quote)))!.images;
      expect(copied.map((image) => image.caption)).toEqual(["Capa"]);
      // One new file for the cover; the failed copy left neither a row nor a file behind.
      expect(await countStoredFiles()).toBe(filesBefore + 1);
      expect(logged.some((line) => line.includes("IMAGE_COPY_FAILED"))).toBe(true);
      expect(logged.join("")).not.toContain("FALHA-NA-COPIA");
    } finally {
      await queryAsOwner(`
        DROP TRIGGER fail_copy_caption ON sales.quote_image;
        DROP FUNCTION public.fail_copy_caption();
      `);
    }
  });

  it("imports a free Commons picture as a PROPOSAL picture and lists its credits", async () => {
    const attribution = {
      author: "Ana Fotógrafa",
      licence: "CC BY-SA 4.0",
      licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
      sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.png",
    };
    const fileStore = createEncryptedFileStore({
      directory: imageDirectory,
      key: Buffer.alloc(32, 7),
    });
    const importer = createPostgresStaffQuoteImageOperations(persistence, {
      sessionResolver,
      fileStore,
      commons: {
        resolve: async (fileTitle: string) => ({
          fileTitle,
          downloadUrl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Castelo.png",
          mime: "image/png" as const,
          width: 1,
          height: 1,
          attribution,
        }),
        download: async () => PNG_BYTES,
      },
    });
    const view = await newQuote(lead);
    const quoteId = idOf(view.quote);
    const imported = await importer.importFromCommons(editorCookie, quoteId, "File:Castelo.png");
    expect(imported).toMatchObject({ purpose: "PROPOSAL", attribution, isCover: false });
    const listed = await images.listImages(editorCookie, quoteId);
    expect(listed?.images.find((image) => image.id === imported?.id)).toMatchObject({
      purpose: "PROPOSAL",
      attribution,
    });

    // Duplicating the quote keeps the credits: the copy shows the same author and licence.
    const copy = await quotes.duplicateQuote(editorCookie, quoteId, { leadId: null });
    const copied = (await images.listImages(editorCookie, idOf(copy.quote)))!.images;
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ purpose: "PROPOSAL", attribution });
    expect(copied[0]!.id).not.toBe(imported!.id);
  });
});
