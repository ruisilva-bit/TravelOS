import { describe, expect, it, vi } from "vitest";
import {
  InputValidationError,
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  PlaceLookupUnavailableError,
  QuoteImageRejectedError,
  StaffAuthorizationError,
  type StaffCatalogImageOperations,
  type StaffPixabayOperations,
  type StaffQuoteImageOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";

import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";
import { isPrivateCacheablePath } from "../src/http-security.js";
import { createPixabayKeySource } from "../src/pixabay-key.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const quoteId = "00000000-0000-7000-8000-000000000101";
const itemId = "00000000-0000-7000-8000-000000000201";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const KEY = "00000000-0123456789abcdef0123456789abcdef";

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const harness = () => {
  const pixabay = { searchPhotos: vi.fn(), readThumb: vi.fn() };
  const quoteImages = { importFromPixabay: vi.fn() };
  const catalogImages = { importFromPixabay: vi.fn() };
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (route, handler) => handlers.set(`GET ${route}`, handler),
    post: (route, handler) => handlers.set(`POST ${route}`, handler),
    patch: (route, handler) => handlers.set(`PATCH ${route}`, handler),
    put: (route, handler) => handlers.set(`PUT ${route}`, handler),
    delete: (route, handler) => handlers.set(`DELETE ${route}`, handler),
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    pixabayOperations: pixabay as unknown as StaffPixabayOperations,
    quoteImageOperations: quoteImages as unknown as StaffQuoteImageOperations,
    catalogImageOperations: catalogImages as unknown as StaffCatalogImageOperations,
  });
  const invoke = async (
    key: string,
    options: { origin?: boolean; body?: unknown; query?: Record<string, string> } = {},
  ) => {
    const handler = handlers.get(key);
    if (handler === undefined) throw new Error(`Missing handler ${key}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      headers: new Map<string, string>(),
      ended: undefined as Uint8Array | undefined,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: string) {
        this.headers.set(name.toLowerCase(), String(value));
      },
      end(chunk?: Uint8Array) {
        this.ended = chunk;
      },
      json(value: unknown) {
        this.body = value;
      },
    };
    let nextError: unknown;
    handler(
      {
        method: key.split(" ")[0] ?? "GET",
        url: "/x",
        originalUrl: "/x",
        headers: {
          host: "admin.example.test",
          cookie: "session=opaque",
          ...(options.origin === false ? {} : { origin: "https://admin.example.test" }),
        },
        params: { quoteId, itemId },
        query: options.query ?? {},
        ...(options.body === undefined ? {} : { body: options.body }),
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
  return { invoke, pixabay, quoteImages, catalogImages, handlers };
};

const SEARCH = "GET /api/admin/places/pixabay";
const THUMB = "GET /api/admin/places/pixabay/thumb";
const QUOTE_IMPORT = "POST /api/admin/quotes/:quoteId/images/from-pixabay";
const CATALOG_IMPORT = "POST /api/admin/catalog/:itemId/images/from-pixabay";
const photo = {
  id: 195893,
  author: "Maria Foto",
  pageUrl: "https://pixabay.com/photos/funchal-madeira-195893/",
  tags: "funchal, madeira",
  width: 5472,
  height: 3648,
};
const record = {
  id: "00000000-0000-7000-8000-0000000000a1",
  quoteId,
  mime: "image/jpeg",
  sizeBytes: 7,
  width: 5472,
  height: 3648,
  purpose: "PROPOSAL",
  lineId: null,
  isCover: false,
  caption: null,
  position: 0,
  attribution: {
    author: "Maria Foto",
    licence: "Pixabay Content License",
    licenceUrl: "https://pixabay.com/service/license-summary/",
    sourceUrl: photo.pageUrl,
  },
  lockVersion: 0n,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

describe("Pixabay search and thumbnail routes", () => {
  it("lists the photos with ids and credits only, and validates the query", async () => {
    const { invoke, pixabay } = harness();
    pixabay.searchPhotos.mockResolvedValue([photo]);
    const response = await invoke(SEARCH, { query: { q: "Madeira" } });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ photos: [photo] });
    expect(pixabay.searchPhotos).toHaveBeenCalledWith("session=opaque", { q: "Madeira" });
    expect((await invoke(SEARCH, { query: { q: "ab" } })).statusCode).toBe(400);
    expect((await invoke(SEARCH, { query: { q: "Madeira", key: "x" } })).statusCode).toBe(400);
    expect((await invoke(SEARCH, { query: {} })).statusCode).toBe(400);
  });

  it("answers fixed codes: 503 when the key is missing, 502 when Pixabay does not answer, 403 without permission", async () => {
    const { invoke, pixabay } = harness();
    pixabay.searchPhotos.mockRejectedValueOnce(new PixabayNotConfiguredError());
    const missing = await invoke(SEARCH, { query: { q: "Madeira" } });
    expect(missing.statusCode).toBe(503);
    expect(missing.body).toEqual({ error: "PIXABAY_NOT_CONFIGURED" });
    pixabay.searchPhotos.mockRejectedValueOnce(new PlaceLookupUnavailableError());
    const down = await invoke(SEARCH, { query: { q: "Madeira" } });
    expect(down.statusCode).toBe(502);
    expect(down.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
    pixabay.searchPhotos.mockRejectedValueOnce(new StaffAuthorizationError("FORBIDDEN"));
    expect((await invoke(SEARCH, { query: { q: "Madeira" } })).statusCode).toBe(403);
    pixabay.searchPhotos.mockRejectedValueOnce(new InputValidationError("bad"));
    expect((await invoke(SEARCH, { query: { q: "Madeira" } })).statusCode).toBe(400);
  });

  it("serves the thumbnail through this server with a private one-day cache, and 404 for an unknown id", async () => {
    const { invoke, pixabay } = harness();
    pixabay.readThumb.mockResolvedValue({ bytes: JPEG, mime: "image/jpeg" });
    const response = await invoke(THUMB, { query: { id: "195893" } });
    expect(response.statusCode).toBe(200);
    expect(pixabay.readThumb).toHaveBeenCalledWith("session=opaque", { id: 195893 });
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    expect(response.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe("inline");
    expect(response.ended).toEqual(JPEG);
    pixabay.readThumb.mockRejectedValueOnce(new PixabayImportRefusedError());
    expect((await invoke(THUMB, { query: { id: "195893" } })).statusCode).toBe(404);
    pixabay.readThumb.mockRejectedValueOnce(new PlaceLookupUnavailableError());
    expect((await invoke(THUMB, { query: { id: "195893" } })).statusCode).toBe(502);
    for (const id of ["0", "-3", "1.5", "abc", ""]) {
      expect((await invoke(THUMB, { query: { id } })).statusCode).toBe(400);
    }
    expect(pixabay.readThumb).toHaveBeenCalledTimes(3);
  });

  it("exempts the Pixabay thumbnail (and only it) from the no-store middleware", () => {
    expect(isPrivateCacheablePath("/api/admin/places/pixabay/thumb?id=1")).toBe(true);
    expect(isPrivateCacheablePath("/api/admin/places/pixabay?q=Madeira")).toBe(false);
    expect(isPrivateCacheablePath("/api/admin/places/pixabay/thumb/x")).toBe(false);
  });
});

describe("Pixabay import routes", () => {
  it("imports into a quote and into a catalog item with a canonical Origin only", async () => {
    const { invoke, quoteImages, catalogImages } = harness();
    quoteImages.importFromPixabay.mockResolvedValue(record);
    const imported = await invoke(QUOTE_IMPORT, { body: { pixabayId: 195893 } });
    expect(imported.statusCode).toBe(201);
    expect(imported.body).toMatchObject({ attribution: { licence: "Pixabay Content License" } });
    expect(quoteImages.importFromPixabay).toHaveBeenCalledWith("session=opaque", quoteId, 195893);
    catalogImages.importFromPixabay.mockResolvedValue({
      id: record.id,
      catalogItemId: itemId,
      mime: record.mime,
      sizeBytes: record.sizeBytes,
      width: record.width,
      height: record.height,
      caption: null,
      position: 0,
      attribution: record.attribution,
      lockVersion: 0n,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    });
    expect((await invoke(CATALOG_IMPORT, { body: { pixabayId: 195893 } })).statusCode).toBe(201);
    for (const key of [QUOTE_IMPORT, CATALOG_IMPORT]) {
      expect((await invoke(key, { origin: false, body: { pixabayId: 195893 } })).statusCode).toBe(
        403,
      );
      // Only the id is taken: never an address, a title or extra fields.
      for (const body of [
        {},
        { pixabayId: "195893" },
        { pixabayId: 0 },
        { pixabayId: 1, url: "x" },
      ]) {
        expect((await invoke(key, { body })).statusCode).toBe(400);
      }
    }
    expect(quoteImages.importFromPixabay).toHaveBeenCalledTimes(1);
    expect(catalogImages.importFromPixabay).toHaveBeenCalledTimes(1);
  });

  it("answers fixed codes for every refusal and 404 for an unknown quote or item", async () => {
    const { invoke, quoteImages, catalogImages } = harness();
    for (const [key, operation] of [
      [QUOTE_IMPORT, quoteImages.importFromPixabay],
      [CATALOG_IMPORT, catalogImages.importFromPixabay],
    ] as const) {
      const body = { pixabayId: 5 };
      operation.mockRejectedValueOnce(new PixabayImportRefusedError());
      const refused = await invoke(key, { body });
      expect([refused.statusCode, refused.body]).toEqual([
        422,
        { error: "PIXABAY_NOT_IMPORTABLE" },
      ]);
      operation.mockRejectedValueOnce(new PixabayNotConfiguredError());
      const missing = await invoke(key, { body });
      expect([missing.statusCode, missing.body]).toEqual([
        503,
        { error: "PIXABAY_NOT_CONFIGURED" },
      ]);
      operation.mockRejectedValueOnce(new PlaceLookupUnavailableError());
      expect((await invoke(key, { body })).statusCode).toBe(502);
      operation.mockRejectedValueOnce(new QuoteImageRejectedError("TOO_LARGE"));
      expect((await invoke(key, { body })).statusCode).toBe(413);
      operation.mockRejectedValueOnce(new QuoteImageRejectedError("UNSUPPORTED_TYPE"));
      expect((await invoke(key, { body })).statusCode).toBe(415);
      operation.mockRejectedValueOnce(new StaffAuthorizationError("FORBIDDEN"));
      expect((await invoke(key, { body })).statusCode).toBe(403);
      operation.mockResolvedValueOnce(null);
      expect((await invoke(key, { body })).statusCode).toBe(404);
    }
  });
});

describe("Pixabay key source", () => {
  it("keeps the first good key, treats a missing or odd file as not configured and checks again later", async () => {
    let content: string | Error = new Error("ENOENT");
    const read = vi.fn(async () => {
      if (content instanceof Error) throw content;
      return content;
    });
    const source = createPixabayKeySource(read);
    expect(await source.read()).toBeNull();
    // An odd file (spaces, a URL, a very short text, nothing) is not a key.
    for (const odd of ["not a key at all", "https://example.test/?key=abc", "abc", ""]) {
      content = odd;
      expect(await source.read()).toBeNull();
    }
    // The file can be added later without a restart; then the key is kept in memory.
    content = `${KEY}\n`;
    expect(await source.read()).toBe(KEY);
    content = new Error("EACCES");
    expect(await source.read()).toBe(KEY);
    expect(read).toHaveBeenCalledTimes(6);
  });
});
