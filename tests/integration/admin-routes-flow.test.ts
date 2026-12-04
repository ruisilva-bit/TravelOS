import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createStaffAgencyProfileOperations,
  createStaffGatewayStatusOperations,
  OWNER_ROLE_PERMISSION_IDS,
} from "@travelos/backend-core";
import {
  createPostgresAgencyProfileRepository,
  createPostgresStaffCrmOperations,
  createPostgresStaffLeadOperations,
  createPostgresStaffPipelineOperations,
  createPostgresStaffQuoteOperations,
  createShareTokenCrypto,
  readGatewayStateRow,
  retryGatewayDeadLetters,
} from "../../packages/database/src/index.js";
import { createUuidV7 } from "../../packages/database/src/uuidv7.js";
import {
  registerAdminRoutes,
  type AdminExpressApplication,
} from "../../apps/admin-api/src/admin-routes.js";
import {
  createOwnerClient,
  createStaff,
  registrySessionResolver,
  type StaffSessionRegistry,
} from "./helpers/postgres.js";
import {
  agencyId,
  databaseName,
  persistence,
  queryAsOwner,
  setupTripFixtures,
  sqlLiteral,
  staffAccessRepository,
  teardownTripFixtures,
} from "./helpers/trip-fixtures.js";

// Route-level smoke over a real database: every response contract (strict Zod parse) is exercised
// with data the way the app really produces it, so a contract that is stricter than the data shows up
// here as a 500 instead of in front of the agency.
type Handler = Parameters<AdminExpressApplication["get"]>[1];

const policy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};

describe.sequential("admin routes over PostgreSQL never answer 500", () => {
  const sessions: StaffSessionRegistry = new Map();
  const handlers = new Map<string, Handler>();
  let cookie = "";
  const agency = sqlLiteral(agencyId);

  interface Reply {
    readonly status: number;
    readonly body: unknown;
    readonly error: unknown;
  }

  const call = async (
    key: string,
    options: {
      readonly params?: Record<string, string>;
      readonly body?: unknown;
      readonly query?: Record<string, string>;
    } = {},
  ): Promise<Reply> => {
    const handler = handlers.get(key);
    if (handler === undefined) throw new Error(`Missing handler ${key}`);
    let status = 200;
    let body: unknown;
    let error: unknown;
    let finished: () => void = () => undefined;
    const done = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const response = {
      status(code: number) {
        status = code;
        return this;
      },
      setHeader() {},
      end() {
        finished();
      },
      json(value: unknown) {
        body = value;
        finished();
      },
    };
    handler(
      {
        method: key.split(" ")[0] ?? "GET",
        url: "/x",
        headers: { host: "admin.example.test", origin: "https://admin.example.test", cookie },
        body: options.body,
        params: options.params ?? {},
        query: options.query ?? {},
      },
      response,
      (caught: unknown) => {
        error = caught ?? new Error("next() without error");
        finished();
      },
    );
    await done;
    return { status, body, error };
  };

  const ok = async (key: string, options: Parameters<typeof call>[1] = {}): Promise<unknown> => {
    const reply = await call(key, options);
    if (reply.error !== undefined) {
      const failure = reply.error as { name?: string; issues?: unknown };
      throw new Error(
        `${key} -> 500 ${failure.name ?? "?"} ${JSON.stringify(failure.issues ?? String(reply.error))}`,
      );
    }
    expect(reply.status, `${key} status`).toBeLessThan(300);
    return reply.body;
  };

  const seedLead = async (
    customerId: string | null,
    columns: Record<string, string> = {},
  ): Promise<string> => {
    const id = createUuidV7();
    const extraNames = Object.keys(columns)
      .map((name) => `, "${name}"`)
      .join("");
    const extraValues = Object.values(columns)
      .map((value) => `, ${value}`)
      .join("");
    await queryAsOwner(
      `INSERT INTO "sales"."lead" ("id", "agencyId", "source", "contactGivenName", "contactFamilyName",
                                   "state", "lockVersion", "customerId"${extraNames})
       VALUES ('${id}'::uuid, ${agency}::uuid, 'WEBSITE', 'Ana', 'Rota', 'OPEN', 1,
               ${customerId === null ? "NULL" : `'${customerId}'::uuid`}${extraValues})`,
    );
    return id;
  };

  const seedCustomer = async (): Promise<string> => {
    const id = createUuidV7();
    await queryAsOwner(
      `INSERT INTO "crm"."customer" ("id", "agencyId", "displayName")
       VALUES ('${id}'::uuid, ${agency}::uuid, 'Marta Quintela')`,
    );
    return id;
  };

  beforeAll(async () => {
    await setupTripFixtures("travelos_routes");
    const owner = await createOwnerClient(databaseName);
    const staff = await createStaff(owner, sessions, "routes", [...OWNER_ROLE_PERMISSION_IDS], {
      agencyId,
    });
    await owner.end();
    cookie = staff.cookie;
    const sessionResolver = registrySessionResolver(sessions);
    const application: AdminExpressApplication = {
      get: (path, handler) => handlers.set(`GET ${path}`, handler),
      post: (path, handler) => handlers.set(`POST ${path}`, handler),
      patch: (path, handler) => handlers.set(`PATCH ${path}`, handler),
      put: (path, handler) => handlers.set(`PUT ${path}`, handler),
      delete: (path, handler) => handlers.set(`DELETE ${path}`, handler),
    };
    registerAdminRoutes(application, {
      policy,
      tripOperations: {} as never,
      leadOperations: createPostgresStaffLeadOperations(persistence!, sessionResolver),
      crmOperations: createPostgresStaffCrmOperations(persistence!, sessionResolver),
      pipelineOperations: createPostgresStaffPipelineOperations(persistence!, {
        sessionResolver,
        nowEpochMs: Date.now,
      }),
      quoteOperations: createPostgresStaffQuoteOperations(persistence!, {
        sessionResolver,
        shareTokens: createShareTokenCrypto(),
        publicBaseUrl: "https://admin.example.test",
        nowEpochMs: Date.now,
      }),
      agencyProfileOperations: createStaffAgencyProfileOperations({
        repository: createPostgresAgencyProfileRepository(persistence!),
        authorizationRepository: staffAccessRepository,
        sessionResolver,
      }),
      gatewayStatusOperations: createStaffGatewayStatusOperations({
        enabled: false,
        publicBaseUrl: undefined,
        readState: () => readGatewayStateRow(persistence!),
        retryDeadLetters: () => retryGatewayDeadLetters(persistence!),
        authorizationRepository: staffAccessRepository,
        sessionResolver,
      }),
    });
  });

  afterAll(async () => {
    await teardownTripFixtures();
  });

  it("serves leads, board, stages, automations and lost reasons for leads with and without intake data", async () => {
    const plain = await seedLead(null);
    const withIntake = await seedLead(null, {
      destination: "'Funchal'",
      travelStartDate: "'2027-03-10'",
      travelEndDate: "'2027-03-17'",
      adultCount: "2",
      childCount: "1",
    });
    const sparse = await seedLead(null, { adultCount: "1" });
    await ok("GET /api/admin/leads");
    for (const leadId of [plain, withIntake, sparse]) {
      const detail = (await ok("GET /api/admin/leads/:leadId", { params: { leadId } })) as {
        pipeline: unknown;
      };
      expect(detail.pipeline).not.toBeNull();
    }
    await ok("GET /api/admin/pipeline/board");
    await ok("GET /api/admin/pipeline/stages");
    await ok("GET /api/admin/pipeline/automations");
    await ok("GET /api/admin/pipeline/lost-reasons");
    await ok("GET /api/admin/agency/profile");
    await ok("GET /api/admin/gateway/status");
  });

  it("serves a quote whose lines cost more than they sell for (negative profit and margin)", async () => {
    const customerId = await seedCustomer();
    const leadId = await seedLead(customerId);
    const created = (await ok("POST /api/admin/quotes", { body: { leadId } })) as { id: string };
    const params = { quoteId: created.id };
    // NET filled in first, PVP and recommended still empty: this is how a quote is typed.
    const view = (await ok("POST /api/admin/quotes/:quoteId/lines", {
      params,
      body: {
        section: "BASE",
        category: "ACCOMMODATION",
        service: "Hotel",
        netSupplierMinor: "70000",
      },
    })) as { totals: { profitMinor: string; recommendedMarginMinor: string } };
    expect(view.totals.profitMinor).toBe("-70000");
    expect(view.totals.recommendedMarginMinor).toBe("-70000");
    await ok("GET /api/admin/quotes/:quoteId", { params });
  });

  it("serves customers, customer detail and search", async () => {
    const customerId = await seedCustomer();
    await ok("GET /api/admin/customers");
    await ok("GET /api/admin/customers/:customerId", { params: { customerId } });
    await ok("GET /api/admin/search", { query: { q: "Marta" } });
  });

  it("serves the quote flow for quotes without dates or lines, then with lines, days, preview and send", async () => {
    const customerId = await seedCustomer();
    const leadId = await seedLead(customerId, {
      destination: "'Funchal'",
      travelStartDate: "'2027-03-10'",
      travelEndDate: "'2027-03-17'",
      adultCount: "2",
      childCount: "0",
    });
    // Bare quote: no dates, no lines.
    const bare = (await ok("POST /api/admin/quotes", { body: { leadId } })) as { id: string };
    const quoteId = bare.id;
    const params = { quoteId };
    let detail = (await ok("GET /api/admin/quotes/:quoteId", { params })) as {
      quote: { lockVersion: string };
    };
    await ok("GET /api/admin/quotes", {});
    await ok("GET /api/admin/leads/:leadId/quotes", { params: { leadId } });
    // The preview of an empty draft may be refused with a client error, but never a 500.
    const emptyPreview = await call("GET /api/admin/quotes/:quoteId/preview", { params });
    expect(emptyPreview.error, "empty preview").toBeUndefined();

    const header = (await ok("PATCH /api/admin/quotes/:quoteId", {
      params,
      body: {
        expectedLockVersion: detail.quote.lockVersion,
        title: "Funchal · Marta Quintela",
        destination: "Funchal",
        startDate: "2027-03-10",
        endDate: "2027-03-17",
        adults: 2,
        children: 0,
        validUntil: "2027-12-31",
        pvpOverrideMinor: null,
        targetMarginBp: 1500,
        agencyNetShareBp: 0,
        depositBp: 3000,
        balanceDueDays: 30,
        heroImageUrl: null,
        intro: null,
        internalNotes: null,
        excludedItems: [],
      },
    })) as { quote: { lockVersion: string } };
    detail = header;

    const withFlight = (await ok("POST /api/admin/quotes/:quoteId/lines", {
      params,
      body: {
        section: "BASE",
        category: "FLIGHT",
        service: "Voo",
        fromIata: "LIS",
        toIata: "FNC",
        netSupplierMinor: "70000",
        pvpMinor: "95000",
      },
    })) as { lines: { id: string; lockVersion: string }[] };
    await ok("POST /api/admin/quotes/:quoteId/lines", {
      params,
      body: { section: "OPTION", category: "ACTIVITY", service: "Passeio", pvpMinor: "5000" },
    });
    const lineId = withFlight.lines[0]!.id;
    await ok("PATCH /api/admin/quotes/:quoteId/lines/:lineId", {
      params: { quoteId, lineId },
      body: {
        expectedLockVersion: withFlight.lines[0]!.lockVersion,
        category: "FLIGHT",
        service: "Voo LIS–FNC",
      },
    });
    await ok("POST /api/admin/quotes/:quoteId/lines/:lineId/duplicate", {
      params: { quoteId, lineId },
    });
    await ok("POST /api/admin/quotes/:quoteId/apply-margin", {
      params,
      body: { lineIds: null, rounding: "EURO" },
    });
    const days = (await ok("GET /api/admin/quotes/:quoteId", { params })) as {
      quote: { lockVersion: string };
    };
    await ok("PUT /api/admin/quotes/:quoteId/days/:dayIndex", {
      params: { quoteId, dayIndex: "0" },
      body: {
        expectedLockVersion: days.quote.lockVersion,
        title: "Chegada",
        description: "Check-in",
      },
    });
    const preview = await call("GET /api/admin/quotes/:quoteId/preview", { params });
    expect(preview.error, "preview of a priced draft").toBeUndefined();
    expect(preview.status).toBe(200);

    const current = (await ok("GET /api/admin/quotes/:quoteId", { params })) as {
      quote: { lockVersion: string };
    };
    const sent = await call("POST /api/admin/quotes/:quoteId/send", {
      params,
      body: { expectedLockVersion: current.quote.lockVersion, expiresAt: null },
    });
    expect(sent.error, "send").toBeUndefined();
    expect(sent.status).toBe(200);
    await ok("GET /api/admin/quotes/:quoteId", { params });
    void randomUUID;
  });
});
