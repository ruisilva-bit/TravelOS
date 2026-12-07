import { describe, expect, it, vi } from "vitest";
import {
  CommonsImportRefusedError,
  PlaceLookupUnavailableError,
  StaffAuthorizationError,
  type StaffPlaceOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";

import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};

const hotel = {
  osmId: "node/123456",
  name: "Hotel Lisboa Chiado",
  category: "tourism=hotel",
  stars: 4,
  address: "Rua do Carmo 12, 1200-093 Lisboa",
  city: "Lisboa",
  country: "PT",
  lat: 38.7169,
  lon: -9.1399,
  website: "https://hotel.example.test/",
  mapUrl: "https://www.openstreetmap.org/node/123456",
};
const photo = {
  fileTitle: "File:Castelo.jpg",
  thumbUrl:
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Castelo.jpg/640px-Castelo.jpg",
  fullUrl: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Castelo.jpg",
  width: 3000,
  height: 2000,
  mime: "image/jpeg" as const,
  author: "Ana",
  licence: "CC BY-SA 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.jpg",
};

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const harness = (operations: Partial<StaffPlaceOperations>) => {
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
    placeOperations: {
      searchPlaces: vi.fn(async () => []),
      searchPhotos: vi.fn(async () => []),
      ...operations,
    } as StaffPlaceOperations,
  });
  const invoke = async (path: string, query: Record<string, string>) => {
    const handler = handlers.get(`GET ${path}`);
    if (handler === undefined) throw new Error(`Missing handler ${path}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      headers: new Map<string, string>(),
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: string) {
        this.headers.set(name.toLowerCase(), String(value));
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
        method: "GET",
        url: "/x",
        originalUrl: "/x",
        headers: { host: "admin.example.test", cookie: "session=opaque" },
        params: {},
        query,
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

describe("place search routes", () => {
  it("answers the stars and website of a chosen place and refuses a bad id with 400", async () => {
    const placeDetails = vi.fn(async () => ({ stars: 5, website: "https://hotel.example.test/" }));
    const { invoke } = harness({ placeDetails });
    const response = await invoke("/api/admin/places/details", { osmId: "relation/20431565" });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ stars: 5, website: "https://hotel.example.test/" });
    expect((await invoke("/api/admin/places/details", { osmId: "relation/x" })).statusCode).toBe(
      400,
    );
  });

  it("answers the strict place list and passes the kind through", async () => {
    const searchPlaces = vi.fn(async () => [hotel]);
    const { invoke } = harness({ searchPlaces });
    const response = await invoke("/api/admin/places/search", { q: "Hotel Lisboa", kind: "hotel" });
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({ places: [hotel] });
    expect(searchPlaces).toHaveBeenCalledWith(expect.anything(), {
      q: "Hotel Lisboa",
      kind: "hotel",
    });
  });

  it("defaults the kind to place and refuses a short or unknown query with 400", async () => {
    const searchPlaces = vi.fn(async () => []);
    const { invoke } = harness({ searchPlaces });
    await invoke("/api/admin/places/search", { q: "Porto" });
    expect(searchPlaces).toHaveBeenLastCalledWith(expect.anything(), { q: "Porto", kind: "place" });
    const short = await invoke("/api/admin/places/search", { q: "ab" });
    expect(short.statusCode).toBe(400);
    const badKind = await invoke("/api/admin/places/search", { q: "Porto", kind: "beach" });
    expect(badKind.statusCode).toBe(400);
    expect(searchPlaces).toHaveBeenCalledTimes(1);
  });

  it("answers 502 LOOKUP_UNAVAILABLE without any upstream text", async () => {
    const { invoke } = harness({
      searchPlaces: vi.fn(async () => {
        throw new PlaceLookupUnavailableError();
      }),
    });
    const response = await invoke("/api/admin/places/search", { q: "Porto" });
    expect(response.statusCode).toBe(502);
    expect(response.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
  });

  it("passes a permission refusal through to the existing 403 handling", async () => {
    const { invoke } = harness({
      searchPhotos: vi.fn(async () => {
        throw new StaffAuthorizationError("FORBIDDEN");
      }),
    });
    const refused = await invoke("/api/admin/places/photos", { q: "Castelo" });
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toBeUndefined();
  });

  it("answers the free photo list and 502 when Commons is unavailable", async () => {
    const ok = harness({ searchPhotos: vi.fn(async () => [photo]) });
    const listed = await ok.invoke("/api/admin/places/photos", { q: "Castelo" });
    expect(listed.body).toEqual({ photos: [photo] });

    const down = harness({
      searchPhotos: vi.fn(async () => {
        throw new PlaceLookupUnavailableError();
      }),
    });
    const failed = await down.invoke("/api/admin/places/photos", { q: "Castelo" });
    expect(failed.statusCode).toBe(502);
    expect(failed.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
  });
});

describe("photo thumbnail route", () => {
  it("streams the checked bytes with a private one-day cache header", async () => {
    const bytes = Uint8Array.from([137, 80, 78, 71]);
    const readPhotoThumb = vi.fn(async () => ({ bytes, mime: "image/png" as const }));
    const { invoke } = harness({ readPhotoThumb });
    const response = await invoke("/api/admin/places/photos/thumb", {
      fileTitle: "File:Castelo.jpg",
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(readPhotoThumb).toHaveBeenCalledWith(expect.anything(), {
      fileTitle: "File:Castelo.jpg",
    });
  });

  it("answers 404 for a title that is not free, 502 without upstream text, 400 for a bad query", async () => {
    const refused = harness({
      readPhotoThumb: vi.fn(async () => {
        throw new CommonsImportRefusedError();
      }),
    });
    expect(
      (await refused.invoke("/api/admin/places/photos/thumb", { fileTitle: "File:X.jpg" }))
        .statusCode,
    ).toBe(404);
    const down = harness({
      readPhotoThumb: vi.fn(async () => {
        throw new PlaceLookupUnavailableError();
      }),
    });
    const unavailable = await down.invoke("/api/admin/places/photos/thumb", {
      fileTitle: "File:X.jpg",
    });
    expect(unavailable.statusCode).toBe(502);
    expect(unavailable.body).toEqual({ error: "LOOKUP_UNAVAILABLE" });
    expect(
      (await down.invoke("/api/admin/places/photos/thumb", { fileTitle: "x" })).statusCode,
    ).toBe(400);
  });
});
