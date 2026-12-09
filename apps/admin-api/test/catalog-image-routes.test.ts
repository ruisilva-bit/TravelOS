import { describe, expect, it, vi } from "vitest";
import {
  CatalogItemNotFoundError,
  PlaceLookupUnavailableError,
  QuoteImageRejectedError,
  QuoteRuleError,
  QuoteStaleError,
  StaffAuthorizationError,
  type StaffCatalogImageOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";

import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";
import { isPrivateCacheablePath } from "../src/http-security.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const itemId = "00000000-0000-7000-8000-000000000201";
const imageId = "00000000-0000-7000-8000-0000000000b1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const harness = () => {
  const operations = {
    listImages: vi.fn(),
    uploadImage: vi.fn(),
    importFromCommons: vi.fn(),
    readImage: vi.fn(),
    updateImage: vi.fn(),
    deleteImage: vi.fn(),
  };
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
    catalogImageOperations: operations as unknown as StaffCatalogImageOperations,
  });
  const invoke = async (
    key: string,
    options: {
      origin?: boolean;
      contentType?: string;
      body?: unknown;
      query?: Record<string, string>;
    } = {},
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
          ...(options.contentType === undefined ? {} : { "content-type": options.contentType }),
        },
        params: { itemId, imageId },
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
  return { invoke, operations, handlers };
};

const LIST = "GET /api/admin/catalog/:itemId/images";
const UPLOAD = "POST /api/admin/catalog/:itemId/images";
const COMMONS = "POST /api/admin/catalog/:itemId/images/from-commons";
const PIXABAY = "POST /api/admin/catalog/:itemId/images/from-pixabay";
const PATCH = "PATCH /api/admin/catalog/:itemId/images/:imageId";
const DELETE = "DELETE /api/admin/catalog/:itemId/images/:imageId";
const CONTENT = "GET /api/admin/catalog/:itemId/images/:imageId/content";

const record = {
  id: imageId,
  catalogItemId: itemId,
  mime: "image/png",
  sizeBytes: 11,
  width: 1,
  height: 1,
  caption: null,
  position: 0,
  attribution: null,
  lockVersion: 0n,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
};

describe("staff catalog image routes", () => {
  it("registers the seven routes", () => {
    const { handlers } = harness();
    expect([...handlers.keys()].filter((key) => key.includes("/images")).toSorted()).toEqual(
      [LIST, UPLOAD, COMMONS, PIXABAY, PATCH, DELETE, CONTENT].toSorted(),
    );
  });

  it("refuses every write without the canonical Origin, and never reaches the operations", async () => {
    const { invoke, operations } = harness();
    for (const [key, extra] of [
      [UPLOAD, { contentType: "image/png", body: PNG }],
      [COMMONS, { body: { fileTitle: "File:Castelo.png" } }],
      [PATCH, { body: { expectedLockVersion: "0", caption: "x" } }],
      [DELETE, {}],
    ] as const) {
      expect((await invoke(key, { origin: false, ...extra })).statusCode).toBe(403);
    }
    for (const operation of Object.values(operations)) expect(operation).not.toHaveBeenCalled();
  });

  it("lists, uploads, patches and deletes with the documented answers", async () => {
    const { invoke, operations } = harness();
    operations.listImages.mockResolvedValue({ images: [record] });
    const listed = await invoke(LIST);
    expect(listed.statusCode).toBe(200);
    expect(listed.body).toMatchObject({ images: [{ id: imageId, lockVersion: "0" }] });
    operations.listImages.mockResolvedValue(null);
    expect((await invoke(LIST)).statusCode).toBe(404);

    operations.uploadImage.mockResolvedValue(record);
    const created = await invoke(UPLOAD, { contentType: "image/png", body: PNG });
    expect(created.statusCode).toBe(201);
    expect(operations.uploadImage).toHaveBeenCalledWith("session=opaque", itemId, {
      mime: "image/png",
      bytes: PNG,
    });
    operations.uploadImage.mockResolvedValue(null);
    expect((await invoke(UPLOAD, { contentType: "image/png", body: PNG })).statusCode).toBe(404);

    operations.updateImage.mockResolvedValue({ ...record, caption: "Fachada", lockVersion: 1n });
    const patched = await invoke(PATCH, {
      body: { expectedLockVersion: "0", caption: "Fachada", position: 3 },
    });
    expect(patched.statusCode).toBe(200);
    expect(operations.updateImage).toHaveBeenCalledWith("session=opaque", itemId, imageId, {
      expectedLockVersion: 0n,
      patch: { caption: "Fachada", position: 3 },
    });
    // Position 12 is out of the 12-picture range; unknown fields (a quote's purpose) are refused.
    expect(
      (await invoke(PATCH, { body: { expectedLockVersion: "0", position: 12 } })).statusCode,
    ).toBe(400);
    expect(
      (await invoke(PATCH, { body: { expectedLockVersion: "0", purpose: "PROPOSAL" } })).statusCode,
    ).toBe(400);
    operations.updateImage.mockRejectedValueOnce(new QuoteStaleError());
    expect(
      (await invoke(PATCH, { body: { expectedLockVersion: "0", caption: "x" } })).statusCode,
    ).toBe(409);
  });

  it("answers 415 for a wrong type or a missing raw body, 413 for a large file and 409 at the cap", async () => {
    const { invoke, operations } = harness();
    const noBody = await invoke(UPLOAD, { contentType: "text/plain", body: {} });
    expect(noBody.statusCode).toBe(415);
    expect(noBody.body).toEqual({ error: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
    operations.uploadImage.mockRejectedValueOnce(new QuoteImageRejectedError("TYPE_MISMATCH"));
    expect((await invoke(UPLOAD, { contentType: "image/jpeg", body: PNG })).statusCode).toBe(415);
    operations.uploadImage.mockRejectedValueOnce(new QuoteImageRejectedError("TOO_LARGE"));
    const large = await invoke(UPLOAD, { contentType: "image/png", body: PNG });
    expect(large.statusCode).toBe(413);
    expect(large.body).toEqual({ error: "INVALID_FILE", reason: "TOO_LARGE" });
    operations.uploadImage.mockRejectedValueOnce(
      new QuoteRuleError("TOO_MANY_IMAGES", "no more than 12"),
    );
    const full = await invoke(UPLOAD, { contentType: "image/png", body: PNG });
    expect(full.statusCode).toBe(409);
    expect(full.body).toEqual({ error: "TOO_MANY_IMAGES" });
  });

  it("refuses a viewer on every write and answers 404 for an unknown item", async () => {
    const { invoke, operations } = harness();
    const forbidden = () => new StaffAuthorizationError("FORBIDDEN");
    operations.uploadImage.mockRejectedValue(forbidden());
    operations.updateImage.mockRejectedValue(forbidden());
    operations.deleteImage.mockRejectedValue(forbidden());
    operations.importFromCommons.mockRejectedValue(forbidden());
    expect((await invoke(UPLOAD, { contentType: "image/png", body: PNG })).statusCode).toBe(403);
    expect(
      (await invoke(PATCH, { body: { expectedLockVersion: "0", caption: "x" } })).statusCode,
    ).toBe(403);
    expect((await invoke(DELETE)).statusCode).toBe(403);
    expect((await invoke(COMMONS, { body: { fileTitle: "File:Castelo.png" } })).statusCode).toBe(
      403,
    );
    operations.deleteImage.mockRejectedValue(new CatalogItemNotFoundError());
    expect((await invoke(DELETE)).statusCode).toBe(404);
  });

  it("imports from Commons with fixed answers for upstream failures", async () => {
    const { invoke, operations } = harness();
    operations.importFromCommons.mockResolvedValue(record);
    expect((await invoke(COMMONS, { body: { fileTitle: "File:Castelo.png" } })).statusCode).toBe(
      201,
    );
    operations.importFromCommons.mockRejectedValueOnce(new PlaceLookupUnavailableError());
    const down = await invoke(COMMONS, { body: { fileTitle: "File:Castelo.png" } });
    expect(down.statusCode).toBe(502);
    expect(down.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
    expect((await invoke(COMMONS, { body: { fileTitle: "Castelo.png" } })).statusCode).toBe(400);
  });

  it("serves /content with its own type, nosniff, inline and a private immutable cache", async () => {
    const { invoke, operations } = harness();
    operations.readImage.mockResolvedValue({ mime: "image/png", bytes: PNG });
    const response = await invoke(CONTENT);
    expect(response.statusCode).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-disposition")).toBe("inline");
    expect(response.headers.get("cache-control")).toBe("private, max-age=86400, immutable");
    expect(response.ended).toEqual(PNG);
    operations.readImage.mockResolvedValue(null);
    expect((await invoke(CONTENT)).statusCode).toBe(404);
  });

  it("DELETE takes an optional expectedLockVersion as a compare-and-set", async () => {
    const { invoke, operations } = harness();
    operations.deleteImage.mockResolvedValue(undefined);
    expect((await invoke(DELETE)).statusCode).toBe(204);
    expect(operations.deleteImage).toHaveBeenLastCalledWith(
      "session=opaque",
      itemId,
      imageId,
      undefined,
    );
    expect((await invoke(DELETE, { query: { expectedLockVersion: "3" } })).statusCode).toBe(204);
    expect(operations.deleteImage).toHaveBeenLastCalledWith("session=opaque", itemId, imageId, 3n);
    expect((await invoke(DELETE, { query: { expectedLockVersion: "x" } })).statusCode).toBe(400);
  });

  it("exempts exactly the catalog /content path from the no-store middleware", () => {
    expect(isPrivateCacheablePath(`/api/admin/catalog/${itemId}/images/${imageId}/content`)).toBe(
      true,
    );
    expect(isPrivateCacheablePath(`/api/admin/catalog/${itemId}/images/${imageId}`)).toBe(false);
    expect(isPrivateCacheablePath(`/api/admin/catalog/${itemId}/images`)).toBe(false);
    expect(isPrivateCacheablePath(`/api/admin/catalog/${itemId}/images/${imageId}/content/x`)).toBe(
      false,
    );
    expect(isPrivateCacheablePath(`/api/admin/catalog/${itemId}`)).toBe(false);
  });
});
