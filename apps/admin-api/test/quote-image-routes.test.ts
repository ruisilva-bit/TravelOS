import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  QuoteImageRejectedError,
  QuoteNotFoundError,
  QuoteStaleError,
  StaffAuthorizationError,
  createStaffTripOperations,
  type OperationalSliceRepository,
  type PublicQuoteImageOperations,
  type PublicShareOperations,
  type StaffQuoteImageOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import {
  STAFF_AUTH_BASE_PATH,
  type AuthRealm,
  type AuthSurfacePolicy,
} from "@travelos/auth-adapters";

import { createAdminApi } from "../src/app.js";
import { createAdminStaffSessionResolver } from "../src/staff-session-resolver.js";
import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";
import { isQuoteImageContentPath } from "../src/http-security.js";
import { PUBLIC_SHARE_HEADERS } from "../src/public-share-routes.js";
import { createStaffInvitationRateLimiter } from "../src/staff-invitation-rate-limit.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const quoteId = "00000000-0000-7000-8000-000000000101";
const imageId = "00000000-0000-7000-8000-0000000000a1";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const token = `${"V".repeat(42)}A`;

// ---------------------------------------------------------------------------------------------------
// Staff routes
// ---------------------------------------------------------------------------------------------------

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const staffHarness = () => {
  const operations = {
    listImages: vi.fn(),
    uploadImage: vi.fn(),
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
    quoteImageOperations: operations as unknown as StaffQuoteImageOperations,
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
        params: { quoteId, imageId },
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
  return { invoke, operations };
};

const UPLOAD = "POST /api/admin/quotes/:quoteId/images";
const PATCH = "PATCH /api/admin/quotes/:quoteId/images/:imageId";
const DELETE = "DELETE /api/admin/quotes/:quoteId/images/:imageId";
const CONTENT = "GET /api/admin/quotes/:quoteId/images/:imageId/content";

describe("staff quote image routes", () => {
  it("refuses every write without the canonical Origin, and never reaches the operations", async () => {
    const { invoke, operations } = staffHarness();
    for (const [key, extra] of [
      [UPLOAD, { contentType: "image/png", body: PNG }],
      [PATCH, { body: { expectedLockVersion: "0", caption: "x" } }],
      [DELETE, {}],
    ] as const) {
      const response = await invoke(key, { origin: false, ...extra });
      expect(response.statusCode).toBe(403);
    }
    expect(operations.uploadImage).not.toHaveBeenCalled();
    expect(operations.updateImage).not.toHaveBeenCalled();
    expect(operations.deleteImage).not.toHaveBeenCalled();
  });

  it("answers 415 for a wrong type or a missing raw body, and 413 for a file that is too large", async () => {
    const { invoke, operations } = staffHarness();
    // No raw body: the parser only fills it for PNG, JPEG, WEBP (and PDF) content types.
    const noBody = await invoke(UPLOAD, { contentType: "text/plain", body: {} });
    expect(noBody.statusCode).toBe(415);
    expect(noBody.body).toEqual({ error: "INVALID_FILE", reason: "UNSUPPORTED_TYPE" });
    operations.uploadImage.mockRejectedValueOnce(new QuoteImageRejectedError("TYPE_MISMATCH"));
    const mismatch = await invoke(UPLOAD, { contentType: "image/jpeg", body: PNG });
    expect(mismatch.statusCode).toBe(415);
    expect(mismatch.body).toEqual({ error: "INVALID_FILE", reason: "TYPE_MISMATCH" });
    operations.uploadImage.mockRejectedValueOnce(new QuoteImageRejectedError("TOO_LARGE"));
    const large = await invoke(UPLOAD, { contentType: "image/png", body: PNG });
    expect(large.statusCode).toBe(413);
    expect(large.body).toEqual({ error: "INVALID_FILE", reason: "TOO_LARGE" });
  });

  it("refuses a viewer on every write (authorization error becomes 403)", async () => {
    const { invoke, operations } = staffHarness();
    const forbidden = () => new StaffAuthorizationError("FORBIDDEN");
    operations.uploadImage.mockRejectedValue(forbidden());
    operations.updateImage.mockRejectedValue(forbidden());
    operations.deleteImage.mockRejectedValue(forbidden());
    expect((await invoke(UPLOAD, { contentType: "image/png", body: PNG })).statusCode).toBe(403);
    expect(
      (await invoke(PATCH, { body: { expectedLockVersion: "0", caption: "x" } })).statusCode,
    ).toBe(403);
    expect((await invoke(DELETE)).statusCode).toBe(403);
  });

  it("serves /content with its own type, nosniff, inline and a private immutable cache", async () => {
    const { invoke, operations } = staffHarness();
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

  it("DELETE takes an optional expectedLockVersion and uses it as a compare-and-set", async () => {
    const { invoke, operations } = staffHarness();
    operations.deleteImage.mockResolvedValue(undefined);
    expect((await invoke(DELETE)).statusCode).toBe(204);
    expect(operations.deleteImage).toHaveBeenLastCalledWith(
      "session=opaque",
      quoteId,
      imageId,
      undefined,
    );
    expect((await invoke(DELETE, { query: { expectedLockVersion: "3" } })).statusCode).toBe(204);
    expect(operations.deleteImage).toHaveBeenLastCalledWith("session=opaque", quoteId, imageId, 3n);
    expect((await invoke(DELETE, { query: { expectedLockVersion: "x" } })).statusCode).toBe(400);
    expect((await invoke(DELETE, { query: { other: "1" } })).statusCode).toBe(400);
    operations.deleteImage.mockRejectedValueOnce(new QuoteStaleError());
    expect((await invoke(DELETE, { query: { expectedLockVersion: "1" } })).statusCode).toBe(409);
  });

  it("exempts exactly the /content path from the no-store middleware", () => {
    expect(isQuoteImageContentPath(`/api/admin/quotes/${quoteId}/images/${imageId}/content`)).toBe(
      true,
    );
    expect(isQuoteImageContentPath(`/api/admin/quotes/${quoteId}/images/${imageId}`)).toBe(false);
    expect(isQuoteImageContentPath(`/api/admin/quotes/${quoteId}/images`)).toBe(false);
    expect(
      isQuoteImageContentPath(`/api/admin/quotes/${quoteId}/images/${imageId}/content/x`),
    ).toBe(false);
    // The place-photo thumbnail route is the only other cached admin response.
    expect(isQuoteImageContentPath("/api/admin/places/photos/thumb?fileTitle=File%3AX.jpg")).toBe(
      true,
    );
    expect(isQuoteImageContentPath("/api/admin/places/photos")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------
// Public route over the real application (headers, rate limits, raw parser)
// ---------------------------------------------------------------------------------------------------

const expectedHost = "admin.example.test";
const tripOps = (): PublicShareOperations => ({
  readPublicShare: vi.fn(() => Promise.reject(new QuoteNotFoundError())),
});

const openPublic = async (
  images: PublicQuoteImageOperations,
  limits: { page?: number; image?: number } = {},
) =>
  createAdminApi({
    expectedHost,
    publicShare: {
      operations: tripOps(),
      rateLimiter: createStaffInvitationRateLimiter({
        maxAttempts: limits.page ?? 1_000,
        windowMs: 60_000,
      }),
      imageRateLimiter: createStaffInvitationRateLimiter({
        maxAttempts: limits.image ?? 1_000,
        windowMs: 60_000,
      }),
      quoteImageOperations: images,
      canonicalOrigin: "https://admin.example.test",
    },
  });

afterEach(() => vi.restoreAllMocks());

describe("public picture route /v/:token/images/:imageId", () => {
  it("answers the same constant 404 for every refusal, and the bytes with safe headers otherwise", async () => {
    const readPublicImage = vi.fn(async (presented: unknown, id: string) => {
      if (presented === token && id === imageId) return { mime: "image/png", bytes: PNG };
      // Unknown token, revoked, expired, REFERENCE picture, another quote's picture: all one refusal.
      throw new QuoteNotFoundError();
    });
    const application = await openPublic({ readPublicImage });
    try {
      const get = (path: string) =>
        request(application.getHttpServer()).get(path).set("Host", expectedHost);
      const ok = await get(`/v/${token}/images/${imageId}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => done(null, Buffer.concat(chunks)));
        });
      expect(ok.status).toBe(200);
      expect(ok.headers["content-type"]).toBe("image/png");
      expect(ok.headers["x-content-type-options"]).toBe("nosniff");
      expect(ok.headers["cache-control"]).toBe("private, max-age=86400, immutable");
      expect(ok.headers["referrer-policy"]).toBe("no-referrer");
      expect(Buffer.from(ok.body as Buffer).equals(Buffer.from(PNG))).toBe(true);

      const refusals = [
        `/v/${"W".repeat(42)}A/images/${imageId}`, // unknown token
        `/v/${token}/images/00000000-0000-7000-8000-0000000000b1`, // revoked/expired/REFERENCE/other quote
        `/v/${token}/images/00000000-0000-7000-8000-0000000000b2`,
        `/v/${token}/images/00000000-0000-7000-8000-0000000000b3`,
        `/v/${token}/images/not-a-uuid`,
      ];
      const seen = [];
      for (const path of refusals) {
        const response = await get(path);
        seen.push({
          status: response.status,
          text: response.text,
          headers: Object.fromEntries(
            Object.entries(response.headers).filter(
              ([name]) => !["date", "etag", "content-length", "x-request-id"].includes(name),
            ),
          ),
        });
      }
      expect(seen[0]?.status).toBe(404);
      for (const entry of seen) expect(entry).toEqual(seen[0]);
      expect(seen[0]?.headers["cache-control"]).toBe(PUBLIC_SHARE_HEADERS["Cache-Control"]);
    } finally {
      await application.close();
    }
  });

  it("logs a token-free error code when reading fails for another reason, and still answers the 404", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const readPublicImage = vi.fn(async () => {
      throw new Error(`disk failure for ${token}`);
    });
    const application = await openPublic({ readPublicImage });
    try {
      const response = await request(application.getHttpServer())
        .get(`/v/${token}/images/${imageId}`)
        .set("Host", expectedHost);
      expect(response.status).toBe(404);
      expect(logged).toHaveBeenCalledTimes(1);
      const line = String(logged.mock.calls[0]?.[0]);
      expect(line).toContain("READ_FAILED");
      expect(line).not.toContain(token);
      expect(line).not.toContain("disk failure");
    } finally {
      await application.close();
    }
  });

  it("uses its own, larger rate-limit bucket and never consumes the page bucket", async () => {
    const readPublicImage = vi.fn(async () => ({ mime: "image/png", bytes: PNG }));
    // The page bucket allows ONE request; the picture bucket allows three.
    const application = await openPublic({ readPublicImage }, { page: 1, image: 3 });
    try {
      const image = () =>
        request(application.getHttpServer())
          .get(`/v/${token}/images/${imageId}`)
          .set("Host", expectedHost);
      expect((await image()).status).toBe(200);
      expect((await image()).status).toBe(200);
      expect((await image()).status).toBe(200);
      const limited = await image();
      expect(limited.status).toBe(429);
      expect(limited.headers["retry-after"]).toBeDefined();
      // The page bucket is untouched: its single request is still available.
      const page = await request(application.getHttpServer())
        .get(`/v/${token}`)
        .set("Host", expectedHost);
      expect(page.status).toBe(404);
      const second = await request(application.getHttpServer())
        .get(`/v/${token}`)
        .set("Host", expectedHost);
      expect(second.status).toBe(429);
    } finally {
      await application.close();
    }
  });
});

const staffCookie = "travelos-dev-staff-session=synthetic-session";

const openStaff = async (images: Partial<StaffQuoteImageOperations>) => {
  const session = {
    realm: "STAFF" as const,
    sessionId: "synthetic-session-id",
    principalId: "staff-1",
    expiresAtEpochMs: Date.now() + 60_000,
    agencyId: "00000000-0000-7000-8000-000000000001",
    authorizationEpoch: 1n,
    recentMfaVerifiedAtEpochMs: null,
  };
  const realm: AuthRealm = {
    kind: "STAFF",
    basePath: STAFF_AUTH_BASE_PATH,
    cookieName: "travelos-dev-staff-session",
    secureTransportRequired: false,
    async handle() {
      return new Response("staff-auth", { status: 200 });
    },
    getServerSession: vi.fn(async (incoming: Request) =>
      incoming.headers.get("cookie") === staffCookie ? session : null,
    ),
  };
  const staffAccessRepository = { getStaffAuthorizationSnapshot: vi.fn().mockResolvedValue(null) };
  const tripOperations = createStaffTripOperations({
    repository: {} as OperationalSliceRepository,
    authorizationRepository: staffAccessRepository,
    sessionResolver: createAdminStaffSessionResolver(realm, policy),
  });
  return createAdminApi({
    expectedHost,
    auth: {
      realm,
      policy,
      staffAccessRepository,
      tripOperations,
      quoteImageOperations: images as StaffQuoteImageOperations,
    },
  });
};

describe("staff picture routes over the real application", () => {
  it("answers a file over 10 MB with the documented 413 body", async () => {
    const application = await openStaff({});
    try {
      const response = await request(application.getHttpServer())
        .post(`/api/admin/quotes/${quoteId}/images`)
        .set("Host", expectedHost)
        .set("Origin", "https://admin.example.test")
        .set("Cookie", staffCookie)
        .set("Content-Type", "image/png")
        .send(Buffer.alloc(10 * 1024 * 1024 + 1024, 1));
      expect(response.status).toBe(413);
      expect(response.body).toEqual({ error: "INVALID_FILE", reason: "TOO_LARGE" });
    } finally {
      await application.close();
    }
  });

  it("keeps no-store on every staff answer except the picture bytes, which are privately cacheable", async () => {
    const listImages = vi.fn(async () => ({ images: [] }));
    const readImage = vi.fn(async () => ({ mime: "image/png", bytes: PNG }));
    const application = await openStaff({ listImages, readImage });
    try {
      const list = await request(application.getHttpServer())
        .get(`/api/admin/quotes/${quoteId}/images`)
        .set("Host", expectedHost)
        .set("Cookie", staffCookie);
      expect(list.status).toBe(200);
      expect(list.headers["cache-control"]).toBe("private, no-store");
      const content = await request(application.getHttpServer())
        .get(`/api/admin/quotes/${quoteId}/images/${imageId}/content`)
        .set("Host", expectedHost)
        .set("Cookie", staffCookie);
      expect(content.status).toBe(200);
      expect(content.headers["cache-control"]).toBe("private, max-age=86400, immutable");
      expect(content.headers["content-type"]).toBe("image/png");
      expect(content.headers["x-content-type-options"]).toBe("nosniff");
    } finally {
      await application.close();
    }
  });
});
