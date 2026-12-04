import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  CatalogItemArchivedError,
  CatalogItemNotFoundError,
  CatalogItemStaleError,
  InputValidationError,
  LeadNotFoundError,
  QuoteLineNotFoundError,
  QuoteRuleError,
  QuoteTemplateNotFoundError,
  StaffAuthorizationError,
  asOpaqueId,
  type OpaqueId,
} from "@travelos/backend-core";
import {
  createPostgresStaffCatalogOperations,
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

const seedCustomer = async (displayName: string): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
     VALUES ('${id}'::uuid, ${agency}::uuid, ${sqlLiteral(displayName)})`,
  );
  return id;
};

const seedLead = async (customerId: string | null): Promise<string> => {
  const id = createUuidV7();
  await queryAsOwner(
    `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                 "state", "lockVersion", "customerId")
     VALUES ('${id}'::uuid, ${agency}::uuid, 'WEBSITE', 'Marta', 'Reuso', 'OPEN', 1,
             ${customerId === null ? "NULL" : `'${customerId}'::uuid`})`,
  );
  return id;
};

const sessions: StaffSessionRegistry = new Map();
const sessionResolver = registrySessionResolver(sessions);
const shareTokens = createShareTokenCrypto();

describe.sequential("agency catalog, quote duplication and templates over PostgreSQL", () => {
  let persistence: PostgresPersistence<Record<string, never>>;
  let catalog: ReturnType<typeof createPostgresStaffCatalogOperations>;
  let quotes: ReturnType<typeof createPostgresStaffQuoteOperations>;
  let editorCookie = "";
  let viewerCookie = "";
  let customer = "";
  let lead = "";
  let secondLead = "";
  let undatedLead = "";
  let introLead = "";
  let hotelId: OpaqueId;
  let flightId: OpaqueId;
  let transferId: OpaqueId;
  let owner: Awaited<ReturnType<typeof createOwnerClient>> | null = null;

  beforeAll(async () => {
    await setupTripFixtures("travelos_catalog_reuse");
    persistence = tripFixturePersistence as PostgresPersistence<Record<string, never>>;
    owner = await createOwnerClient(databaseName);
    const editor = await createStaff(
      owner,
      sessions,
      "catalog-editor",
      ["quote.view", "quote.edit", "customer.view"],
      { agencyId: agencyId as string },
    );
    editorCookie = editor.cookie;
    const viewer = await createStaff(owner, sessions, "catalog-viewer", ["quote.view"], {
      agencyId: agencyId as string,
    });
    viewerCookie = viewer.cookie;
    catalog = createPostgresStaffCatalogOperations(persistence, { sessionResolver });
    quotes = createPostgresStaffQuoteOperations(persistence, {
      sessionResolver,
      shareTokens,
      publicBaseUrl: "https://propostas.test",
    });
    customer = await seedCustomer("Marta Reuso Catálogo");
    lead = await seedLead(customer);
    secondLead = await seedLead(customer);
    undatedLead = await seedLead(customer);
    introLead = await seedLead(customer);
  });

  afterAll(async () => {
    await owner?.end();
    await teardownTripFixtures();
  });

  it("creates, searches accent-insensitively, filters and archives catalog items with CAS", async () => {
    hotelId = (
      await catalog.createItem(editorCookie, {
        category: "ACCOMMODATION",
        service: "Hotel Miramar Ocean",
        supplierName: "Hotéis Açores",
        description: "Vista mar, quarto duplo",
        netSupplierMinor: 60_000n,
        recommendedMinor: 80_000n,
        pvpMinor: 90_000n,
        details: { roomType: "Duplo vista mar", boardBasis: "Meia pensão" },
        imageUrl: "https://img.example.test/miramar.jpg",
      })
    ).id;
    flightId = (
      await catalog.createItem(editorCookie, {
        category: "FLIGHT",
        service: "Voo Lisboa Funchal",
        details: { fromIata: "LIS", toIata: "FNC", departTime: "08:30", carrier: "TAP" },
      })
    ).id;
    const transfer = await catalog.createItem(editorCookie, {
      category: "TRANSFER",
      service: "Transfer aeroporto Funchal",
      supplierName: "Transportes Madeira",
    });
    transferId = transfer.id;
    expect(transfer).toMatchObject({
      currency: "EUR",
      archived: false,
      useCount: 0,
      lockVersion: 0n,
    });

    const byAccentlessTerm = await catalog.listItems(editorCookie, {
      q: "acores",
      category: null,
      limit: 20,
    });
    expect(byAccentlessTerm.map((item) => item.id)).toContain(hotelId);
    const byAccentedTerm = await catalog.listItems(editorCookie, {
      q: "Hotéis",
      category: null,
      limit: 20,
    });
    expect(byAccentedTerm.map((item) => item.id)).toEqual([hotelId]);
    const upper = await catalog.createItem(editorCookie, {
      category: "ACTIVITY",
      service: "Visita a Évora",
      supplierName: "ÉVORA TURISMO",
    });
    for (const term of ["evora", "ÉVORA", "Évora"]) {
      const found = await catalog.listItems(editorCookie, { q: term, category: null, limit: 20 });
      expect(found.map((item) => item.id)).toEqual([upper.id]);
    }
    await catalog.archiveItem(editorCookie, upper.id, upper.lockVersion);
    const flights = await catalog.listItems(editorCookie, {
      q: null,
      category: "FLIGHT",
      limit: 20,
    });
    expect(flights.map((item) => item.id)).toEqual([flightId]);

    // Details keep the quote line field names, and only for the category they belong to.
    await expect(
      catalog.createItem(editorCookie, {
        category: "TRANSFER",
        service: "Voo fora de sítio",
        details: { fromIata: "LIS", toIata: "FNC" },
      }),
    ).rejects.toBeInstanceOf(InputValidationError);
    await expect(
      catalog.createItem(editorCookie, {
        category: "OTHER",
        service: "Imagem http",
        imageUrl: "http://img.example.test/a.jpg",
      }),
    ).rejects.toBeInstanceOf(InputValidationError);

    const updated = await catalog.updateItem(editorCookie, transferId, {
      expectedLockVersion: 0n,
      item: {
        category: "TRANSFER",
        service: "Transfer aeroporto Funchal (privado)",
        supplierName: "Transportes Madeira",
      },
    });
    expect(updated).toMatchObject({
      lockVersion: 1n,
      service: "Transfer aeroporto Funchal (privado)",
    });
    await expect(
      catalog.updateItem(editorCookie, transferId, {
        expectedLockVersion: 0n,
        item: { category: "TRANSFER", service: "Stale" },
      }),
    ).rejects.toBeInstanceOf(CatalogItemStaleError);
    await expect(
      catalog.updateItem(editorCookie, createUuidV7() as OpaqueId, {
        expectedLockVersion: 0n,
        item: { category: "TRANSFER", service: "Missing" },
      }),
    ).rejects.toBeInstanceOf(CatalogItemNotFoundError);

    const archived = await catalog.archiveItem(editorCookie, transferId, 1n);
    expect(archived.archived).toBe(true);
    const visible = await catalog.listItems(editorCookie, { q: null, category: null, limit: 100 });
    expect(visible.map((item) => item.id)).not.toContain(transferId);
    await expect(
      catalog.updateItem(editorCookie, transferId, {
        expectedLockVersion: 2n,
        item: { category: "TRANSFER", service: "Depois de arquivar" },
      }),
    ).rejects.toBeInstanceOf(CatalogItemArchivedError);
    await expect(catalog.archiveItem(editorCookie, transferId, 2n)).rejects.toBeInstanceOf(
      CatalogItemArchivedError,
    );
  });

  it("fills a quote line from the catalog with the quote's dates, bumps the use count and refuses archived items", async () => {
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(lead), {
      startDate: "2027-05-10",
      endDate: "2027-05-15",
    });
    const view = await quotes.addLineFromCatalog(editorCookie, quote.id, {
      catalogItemId: hotelId,
      section: "OPTION",
    });
    const line = view.lines.find((entry) => entry.service === "Hotel Miramar Ocean");
    expect(line).toMatchObject({
      section: "OPTION",
      category: "ACCOMMODATION",
      supplier: "Hotéis Açores",
      startDate: "2027-05-10",
      endDate: "2027-05-15",
      netSupplierMinor: 60_000n,
      pvpMinor: 90_000n,
      roomType: "Duplo vista mar",
      boardBasis: "Meia pensão",
      imageUrl: "https://img.example.test/miramar.jpg",
      quantity: 1,
    });
    const flightView = await quotes.addLineFromCatalog(editorCookie, quote.id, {
      catalogItemId: flightId,
      section: "BASE",
    });
    expect(flightView.lines.find((entry) => entry.service === "Voo Lisboa Funchal")).toMatchObject({
      fromIata: "LIS",
      toIata: "FNC",
      departTime: "08:30",
      carrier: "TAP",
    });
    const items = await catalog.listItems(editorCookie, { q: null, category: null, limit: 100 });
    expect(items.find((item) => item.id === hotelId)?.useCount).toBe(1);

    const archivedTransfer = await quotes
      .addLineFromCatalog(editorCookie, quote.id, {
        catalogItemId: transferId,
        section: "BASE",
      })
      .catch((error: unknown) => error);
    expect(archivedTransfer).toBeInstanceOf(CatalogItemNotFoundError);

    const declined = await quotes.createQuote(editorCookie, asOpaqueId(secondLead), {});
    await owner?.query(`UPDATE "sales"."quote" SET state = 'DECLINED' WHERE id = $1::uuid`, [
      declined.id,
    ]);
    await expect(
      quotes.addLineFromCatalog(editorCookie, declined.id, {
        catalogItemId: hotelId,
        section: "BASE",
      }),
    ).rejects.toBeInstanceOf(QuoteRuleError);
  });

  it("saves a quote line to the catalog and lists supplier names from catalog and quote lines", async () => {
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(secondLead), {
      startDate: "2027-06-01",
      endDate: "2027-06-02",
    });
    const withFlight = await quotes.addLine(editorCookie, quote.id, {
      section: "BASE",
      line: {
        category: "FLIGHT",
        service: "",
        supplier: "SATA Internacional",
        netSupplierMinor: 40_000n,
        recommendedMinor: 50_000n,
        pvpMinor: 55_000n,
        fromIata: "LIS",
        toIata: "PDL",
        departTime: "07:15",
        carrier: "SATA",
        flightNumber: "SP1",
        internalNote: "Nota interna que não entra no catálogo",
      },
    });
    const flightLine = withFlight.lines.find((line) => line.category === "FLIGHT");
    expect(flightLine).toBeDefined();
    const saved = await catalog.saveLineToCatalog(
      editorCookie,
      quote.id,
      flightLine?.id as OpaqueId,
    );
    expect(saved).toMatchObject({
      category: "FLIGHT",
      service: "Voo LIS–PDL",
      supplierName: "SATA Internacional",
      netSupplierMinor: 40_000n,
      details: {
        fromIata: "LIS",
        toIata: "PDL",
        departTime: "07:15",
        carrier: "SATA",
        flightNumber: "SP1",
      },
      useCount: 0,
    });
    expect(
      JSON.stringify(saved, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ).not.toContain("Nota interna");
    await expect(
      catalog.saveLineToCatalog(editorCookie, quote.id, createUuidV7() as OpaqueId),
    ).rejects.toBeInstanceOf(QuoteLineNotFoundError);

    expect(await catalog.listSuppliers(editorCookie, "sata")).toEqual(["SATA Internacional"]);
    expect(await catalog.listSuppliers(editorCookie, "açores")).toEqual(["Hotéis Açores"]);
  });

  it("duplicates a quote as a new DRAFT with lines, days, rounding and proposal text but no versions", async () => {
    const source = await quotes.createQuote(editorCookie, asOpaqueId(introLead), {
      title: "Madeira em família",
      startDate: "2027-07-01",
      endDate: "2027-07-08",
    });
    await quotes.updateQuote(editorCookie, source.id, {
      expectedLockVersion: source.lockVersion,
      patch: {
        title: "Madeira em família",
        destination: "Madeira",
        startDate: "2027-07-01",
        endDate: "2027-07-08",
        adults: 2,
        children: 1,
        validUntil: "2027-08-01",
        pvpOverrideMinor: null,
        targetMarginBp: 1500,
        agencyNetShareBp: 2000,
        depositBp: 3000,
        balanceDueDays: 45,
        heroImageUrl: null,
        intro: "Uma semana tranquila",
        internalNotes: "Cliente prefere quartos baixos",
        excludedItems: ["Gorjetas"],
      },
    });
    const withLine = await quotes.addLineFromCatalog(editorCookie, source.id, {
      catalogItemId: hotelId,
      section: "BASE",
    });
    const sourceView = await quotes.setRounding(editorCookie, source.id, {
      expectedLockVersion: withLine.quote.lockVersion,
      rounding: "TEN_EUROS",
    });
    const withDay = await quotes.upsertDay(editorCookie, source.id, {
      expectedLockVersion: sourceView.quote.lockVersion,
      dayIndex: 0,
      day: { title: "Chegada ao Funchal", description: "Check-in no hotel" },
    });

    const copy = await quotes.duplicateQuote(editorCookie, source.id, { leadId: null });
    expect(copy.quote).toMatchObject({
      state: "DRAFT",
      title: "Madeira em família (cópia)",
      destination: "Madeira",
      intro: "Uma semana tranquila",
      internalNotes: "Cliente prefere quartos baixos",
      excludedItems: ["Gorjetas"],
      roundingUnit: "TEN_EUROS",
      leadId: source.leadId,
      startDate: "2027-07-01",
      endDate: "2027-07-08",
      adults: 2,
      children: 1,
    });
    expect(copy.quote.number).not.toBe(source.number);
    expect(copy.quote.id).not.toBe(source.id);
    expect(copy.versions).toEqual([]);
    expect(copy.lines.map((line) => line.service)).toEqual(
      withDay.lines.map((line) => line.service),
    );
    expect(
      copy.lines.every((line) => !withDay.lines.some((original) => original.id === line.id)),
    ).toBe(true);
    expect(copy.days.find((day) => day.title === "Chegada ao Funchal")).toBeDefined();

    // Another lead of the Agency: the copy follows that lead; a lead with no Customer is refused.
    const moved = await quotes.duplicateQuote(editorCookie, source.id, {
      leadId: asOpaqueId(secondLead),
    });
    expect(moved.quote.leadId).toBe(secondLead);
    await expect(
      quotes.duplicateQuote(editorCookie, source.id, { leadId: asOpaqueId(createUuidV7()) }),
    ).rejects.toBeInstanceOf(LeadNotFoundError);
    const unqualified = await seedLead(null);
    await expect(
      quotes.duplicateQuote(editorCookie, source.id, { leadId: asOpaqueId(unqualified) }),
    ).rejects.toBeInstanceOf(QuoteRuleError);
  });

  it("saves a template without customer data, offsets its dates and rebuilds them on a new quote", async () => {
    const source = await quotes.createQuote(editorCookie, asOpaqueId(introLead), {
      title: "Açores para Marta Reuso Catálogo",
      destination: "Açores",
      startDate: "2027-09-10",
      endDate: "2027-09-15",
    });
    const hotel = await quotes.addLine(editorCookie, source.id, {
      section: "BASE",
      line: {
        category: "ACCOMMODATION",
        service: "Hotel Modelo",
        startDate: "2027-09-10",
        endDate: "2027-09-12",
        netSupplierMinor: 10_000n,
        recommendedMinor: 12_000n,
        pvpMinor: 13_000n,
        roomType: "Duplo",
      },
    });
    expect(hotel.lines.some((line) => line.service === "Hotel Modelo")).toBe(true);
    await quotes.addLine(editorCookie, source.id, {
      section: "BASE",
      line: {
        category: "TRANSFER",
        service: "Transfer modelo",
        startDate: "2027-09-12",
        endDate: "2027-09-15",
      },
    });
    await quotes.addLine(editorCookie, source.id, {
      section: "OPTION",
      line: { category: "ACTIVITY", service: "Passeio sem data" },
    });
    // addLine dates every new line from the quote; this line is made undated on purpose.
    await queryAsOwner(
      `UPDATE "sales"."quote_line" SET "startDate" = NULL, "endDate" = NULL
        WHERE "quoteId" = '${source.id}'::uuid AND service = 'Passeio sem data'`,
    );

    const template = await quotes.saveAsTemplate(editorCookie, source.id, {
      name: "Açores 5 dias",
    });
    expect(template).toMatchObject({ name: "Açores 5 dias", lineCount: 3, dayCount: 0 });

    const stored = await queryAsOwner<{ payload: string }>(
      `SELECT "payload"::text AS payload FROM "sales"."quote_template" WHERE id = '${template.id}'::uuid`,
    );
    expect(stored[0]?.payload).not.toContain("Marta");
    expect(stored[0]?.payload).not.toContain("2027-09");
    expect(stored[0]?.payload).not.toContain("Açores para");
    expect(stored[0]?.payload).toContain('"startOffsetDays": 2');

    const listed = await quotes.listTemplates(editorCookie);
    expect(listed.map((entry) => entry.id)).toContain(template.id);

    // The lead's trip start is the new quote's start; every dated line moves by the same offsets.
    await queryAsOwner(
      `UPDATE "sales"."lead" SET "travelStartDate" = '2028-01-10', "travelEndDate" = '2028-01-15',
              "lockVersion" = "lockVersion" + 1
        WHERE id = '${lead}'::uuid`,
    );
    const fromTemplate = await quotes.createQuoteFromTemplate(editorCookie, {
      templateId: template.id,
      leadId: asOpaqueId(lead),
    });
    expect(fromTemplate.quote).toMatchObject({
      startDate: "2028-01-10",
      endDate: "2028-01-15",
      state: "DRAFT",
    });
    const dated = fromTemplate.lines.filter((line) => line.service !== "Passeio sem data");
    expect(dated).toHaveLength(2);
    expect(dated.map((line) => [line.service, line.startDate, line.endDate])).toEqual([
      ["Hotel Modelo", "2028-01-10", "2028-01-12"],
      ["Transfer modelo", "2028-01-12", "2028-01-15"],
    ]);
    expect(fromTemplate.lines.find((line) => line.service === "Passeio sem data")).toMatchObject({
      startDate: null,
      endDate: null,
    });

    // A lead without request dates gets the same lines with no dates at all.
    const undated = await quotes.createQuoteFromTemplate(editorCookie, {
      templateId: template.id,
      leadId: asOpaqueId(undatedLead),
    });
    expect(undated.quote.startDate).toBeNull();
    expect(undated.lines.every((line) => line.startDate === null && line.endDate === null)).toBe(
      true,
    );
    expect(undated.lines).toHaveLength(3);

    await quotes.archiveTemplate(editorCookie, template.id);
    expect((await quotes.listTemplates(editorCookie)).map((entry) => entry.id)).not.toContain(
      template.id,
    );
    await expect(quotes.archiveTemplate(editorCookie, template.id)).rejects.toBeInstanceOf(
      QuoteRuleError,
    );
    await expect(
      quotes.createQuoteFromTemplate(editorCookie, {
        templateId: template.id,
        leadId: asOpaqueId(lead),
      }),
    ).rejects.toBeInstanceOf(QuoteRuleError);
    await expect(
      quotes.createQuoteFromTemplate(editorCookie, {
        templateId: asOpaqueId(createUuidV7()),
        leadId: asOpaqueId(lead),
      }),
    ).rejects.toBeInstanceOf(QuoteTemplateNotFoundError);
  });

  it("keeps catalog and template writes behind permissions and the admin runtime's functions", async () => {
    await expect(
      catalog.listItems(viewerCookie, { q: null, category: null, limit: 5 }),
    ).resolves.toBeDefined();
    await expect(
      catalog.createItem(viewerCookie, { category: "OTHER", service: "Sem permissão" }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    const quote = await quotes.createQuote(editorCookie, asOpaqueId(introLead), {});
    await expect(
      quotes.duplicateQuote(viewerCookie, quote.id, { leadId: null }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    await expect(
      quotes.saveAsTemplate(viewerCookie, quote.id, { name: "Nope" }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);

    expect(
      await queryErrorCode(() =>
        queryAs(ADMIN, `UPDATE "sales"."catalog_item" SET "service" = 'x' WHERE false`),
      ),
    ).toBe("42501");
    expect(
      await queryErrorCode(() =>
        queryAs(
          ADMIN,
          `INSERT INTO "sales"."catalog_item" ("id", "agencyId", "category", "service")
                       VALUES ('${createUuidV7()}'::uuid, ${agency}::uuid, 'OTHER', 'direto')`,
        ),
      ),
    ).toBe("42501");
    expect(
      await queryErrorCode(() =>
        queryAs(ADMIN, `DELETE FROM "sales"."quote_template" WHERE false`),
      ),
    ).toBe("42501");
    expect(
      await queryErrorCode(() =>
        queryAs(ADMIN, `SELECT sales.archive_catalog_item(${agency}::uuid, NULL, 0)`),
      ),
    ).toBe("22023");
  });
});
