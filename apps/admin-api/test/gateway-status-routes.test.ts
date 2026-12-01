import { describe, expect, it, vi } from "vitest";
import {
  StaffAuthorizationError,
  type StaffGatewayStatusOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";
import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const harness = (operations: StaffGatewayStatusOperations | undefined) => {
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (path, handler) => handlers.set(`GET ${path}`, handler),
    post: (path, handler) => handlers.set(`POST ${path}`, handler),
    patch: () => undefined,
    put: () => undefined,
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    ...(operations === undefined ? {} : { gatewayStatusOperations: operations }),
  });
  const invoke = async (
    key = "GET /api/admin/gateway/status",
    extraHeaders: Record<string, string> = {},
  ) => {
    const handler = handlers.get(key);
    if (handler === undefined) return null;
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader() {},
      end() {},
      json(value: unknown) {
        this.body = value;
      },
    };
    let nextError: unknown;
    handler(
      {
        method: key.split(" ")[0] ?? "GET",
        url: key.split(" ")[1] ?? "",
        originalUrl: key.split(" ")[1] ?? "",
        headers: { host: "admin.example.test", cookie: "session=opaque", ...extraHeaders },
        params: {},
        query: {},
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
  return { invoke, handlers };
};

describe("GET /api/admin/gateway/status", () => {
  it("returns the status with the session cookie", async () => {
    const getStatus = vi.fn(async () => ({
      enabled: true,
      lastSuccessAt: "2026-12-01T10:00:00.000Z",
      lastError: "REMOTE_UNAVAILABLE" as const,
      pendingPush: 2,
      deadLetters: 1,
      oldestDeadLetterAgeSeconds: 3600,
      pendingUploads: 4,
      oldestUploadAgeSeconds: 2_400_000,
    }));
    const response = await harness({ getStatus, retryDeadLetters: vi.fn() }).invoke();
    expect(response?.statusCode).toBe(200);
    expect(response?.body).toEqual({
      enabled: true,
      lastSuccessAt: "2026-12-01T10:00:00.000Z",
      lastError: "REMOTE_UNAVAILABLE",
      pendingPush: 2,
      deadLetters: 1,
      oldestDeadLetterAgeSeconds: 3600,
      pendingUploads: 4,
      oldestUploadAgeSeconds: 2_400_000,
    });
    expect(getStatus).toHaveBeenCalledWith("session=opaque");
  });

  it("does not register the route without the operations", () => {
    expect(harness(undefined).handlers.has("GET /api/admin/gateway/status")).toBe(false);
  });

  it("answers 403 when the staff member lacks agency.view", async () => {
    const getStatus = vi.fn(async () => {
      throw new StaffAuthorizationError("FORBIDDEN");
    });
    const response = await harness({ getStatus, retryDeadLetters: vi.fn() }).invoke();
    expect(response?.statusCode).toBe(403);
  });
});

describe("POST /api/admin/gateway/dead-letters/retry", () => {
  const key = "POST /api/admin/gateway/dead-letters/retry";
  const withOrigin = { origin: "https://admin.example.test" };

  it("puts the dead letters back to work and reports how many of each", async () => {
    const retryDeadLetters = vi.fn(async () => ({ pushes: 2, pulls: 1, conversions: 3 }));
    const response = await harness({ getStatus: vi.fn(), retryDeadLetters }).invoke(
      key,
      withOrigin,
    );
    expect(response?.statusCode).toBe(200);
    expect(response?.body).toEqual({ pushes: 2, pulls: 1, conversions: 3 });
    expect(retryDeadLetters).toHaveBeenCalledWith("session=opaque");
  });

  it("refuses a request without the canonical origin and does nothing", async () => {
    const retryDeadLetters = vi.fn(async () => ({ pushes: 0, pulls: 0, conversions: 0 }));
    const response = await harness({ getStatus: vi.fn(), retryDeadLetters }).invoke(key);
    expect(response?.statusCode).toBe(403);
    expect(retryDeadLetters).not.toHaveBeenCalled();
  });

  it("answers 403 without agency.manage_settings", async () => {
    const retryDeadLetters = vi.fn(async () => {
      throw new StaffAuthorizationError("FORBIDDEN");
    });
    const response = await harness({ getStatus: vi.fn(), retryDeadLetters }).invoke(
      key,
      withOrigin,
    );
    expect(response?.statusCode).toBe(403);
  });
});
