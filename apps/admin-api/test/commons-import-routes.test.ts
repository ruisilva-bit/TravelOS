import { describe, expect, it, vi } from "vitest";
import {
  CommonsImportRefusedError,
  PlaceLookupUnavailableError,
  type StaffCatalogOperations,
  type StaffQuoteImageOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";

import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const quoteId = "00000000-0000-7000-8000-000000000101";
const imageId = "00000000-0000-7000-8000-0000000000a1";
const itemId = "00000000-0000-7000-8000-0000000000c1";

const picture = {
  id: imageId,
  quoteId,
  mime: "image/png",
  sizeBytes: 2048,
  width: 3200,
  height: 2000,
  purpose: "PROPOSAL",
  lineId: null,
  isCover: false,
  caption: null,
  position: 0,
  attribution: {
    author: "Ana",
    licence: "CC BY-SA 4.0",
    licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.png",
  },
  lockVersion: "1",
  createdAt: "2026-12-07T10:00:00.000Z",
  updatedAt: "2026-12-07T10:00:00.000Z",
};

const item = {
  id: itemId,
  category: "ACCOMMODATION",
  service: "Hotel Lisboa Chiado",
  supplierName: null,
  description: "4★ · Rua do Carmo 12 · Lisboa",
  netSupplierMinor: null,
  recommendedMinor: null,
  pvpMinor: null,
  currency: "EUR",
  details: { location: "Rua do Carmo 12, 1200-093 Lisboa" },
  imageUrl: null,
  archived: false,
  useCount: 0,
  lastUsedAt: null,
  createdAt: "2026-12-07T10:00:00.000Z",
  updatedAt: "2026-12-07T10:00:00.000Z",
  lockVersion: "0",
  firstImageId: null,
  imageCount: 0,
};

type Handler = Parameters<AdminExpressApplication["post"]>[1];

const harness = (
  quoteImageOperations: Record<string, unknown>,
  catalogOperations: Record<string, unknown>,
) => {
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (path, handler) => handlers.set(`GET ${path}`, handler),
    post: (path, handler) => handlers.set(`POST ${path}`, handler),
    patch: (path, handler) => handlers.set(`PATCH ${path}`, handler),
    put: (path, handler) => handlers.set(`PUT ${path}`, handler),
    delete: (path, handler) => handlers.set(`DELETE ${path}`, handler),
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    quoteImageOperations: quoteImageOperations as unknown as StaffQuoteImageOperations,
    catalogOperations: catalogOperations as unknown as StaffCatalogOperations,
  });
  const invoke = async (path: string, params: Record<string, string>, body: unknown) => {
    const handler = handlers.get(`POST ${path}`);
    if (handler === undefined) throw new Error(`Missing handler ${path}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader() {
        return undefined;
      },
      end() {
        return undefined;
      },
      json(value: unknown) {
        this.body = value;
      },
    };
    let nextError: unknown;
    handler(
      {
        method: "POST",
        url: "/x",
        originalUrl: "/x",
        headers: {
          host: "admin.example.test",
          cookie: "session=opaque",
          origin: "https://admin.example.test",
          "content-type": "application/json",
        },
        params,
        query: {},
        body,
      },
      response,
      (error: unknown) => {
        nextError = error;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (nextError !== undefined) throw nextError;
    return response;
  };
  return { invoke };
};

describe("quote picture import from Commons", () => {
  it("answers 201 with the picture and its credits", async () => {
    const importFromCommons = vi.fn(async () => picture);
    const { invoke } = harness({ importFromCommons }, {});
    const response = await invoke(
      "/api/admin/quotes/:quoteId/images/from-commons",
      { quoteId },
      { fileTitle: "File:Castelo.png" },
    );
    expect(response.statusCode).toBe(201);
    expect(response.body).toEqual(picture);
    expect(importFromCommons).toHaveBeenCalledWith(expect.anything(), quoteId, "File:Castelo.png");
  });

  it("answers 422 for a title that is not a free picture, with a fixed code", async () => {
    const { invoke } = harness(
      {
        importFromCommons: vi.fn(async () => {
          throw new CommonsImportRefusedError();
        }),
      },
      {},
    );
    const response = await invoke(
      "/api/admin/quotes/:quoteId/images/from-commons",
      { quoteId },
      { fileTitle: "File:Privado.jpg" },
    );
    expect(response.statusCode).toBe(422);
    expect(response.body).toEqual({ error: "COMMONS_NOT_IMPORTABLE" });
  });

  it("answers 502 without upstream text, and 400 for a body that is not a File: title", async () => {
    const { invoke } = harness(
      {
        importFromCommons: vi.fn(async () => {
          throw new PlaceLookupUnavailableError();
        }),
      },
      {},
    );
    const down = await invoke(
      "/api/admin/quotes/:quoteId/images/from-commons",
      { quoteId },
      { fileTitle: "File:Castelo.png" },
    );
    expect(down.statusCode).toBe(502);
    expect(down.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
    const bad = await invoke(
      "/api/admin/quotes/:quoteId/images/from-commons",
      { quoteId },
      { fileTitle: "https://evil.example.test/x.png" },
    );
    expect(bad.statusCode).toBe(400);
  });
});

describe("catalog item from a place", () => {
  it("creates an accommodation item and answers 201", async () => {
    const createItemFromPlace = vi.fn(async () => item);
    const { invoke } = harness({}, { createItemFromPlace });
    const response = await invoke(
      "/api/admin/catalog/from-place",
      {},
      {
        osmId: "node/123456",
        name: "Hotel Lisboa Chiado",
        category: "ACCOMMODATION",
        stars: 4,
        address: "Rua do Carmo 12, 1200-093 Lisboa",
        city: "Lisboa",
        website: "https://hotel.example.test/",
        mapUrl: "https://www.openstreetmap.org/node/123456",
      },
    );
    expect(response.statusCode).toBe(201);
    expect(response.body).toMatchObject({ id: itemId, category: "ACCOMMODATION" });
    expect(createItemFromPlace).toHaveBeenCalledTimes(1);
  });

  it("refuses another category or a bad osmId with 400, and creates nothing", async () => {
    const createItemFromPlace = vi.fn(async () => item);
    const { invoke } = harness({}, { createItemFromPlace });
    const wrongCategory = await invoke(
      "/api/admin/catalog/from-place",
      {},
      { osmId: "node/1", name: "Praia", category: "ACTIVITY" },
    );
    expect(wrongCategory.statusCode).toBe(400);
    const badId = await invoke(
      "/api/admin/catalog/from-place",
      {},
      { osmId: "https://x", name: "Hotel", category: "ACCOMMODATION" },
    );
    expect(badId.statusCode).toBe(400);
    expect(createItemFromPlace).not.toHaveBeenCalled();
  });
});
