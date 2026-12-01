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
    post: () => undefined,
    patch: () => undefined,
    put: () => undefined,
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    ...(operations === undefined ? {} : { gatewayStatusOperations: operations }),
  });
  const invoke = async () => {
    const handler = handlers.get("GET /api/admin/gateway/status");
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
        method: "GET",
        url: "/api/admin/gateway/status",
        originalUrl: "/api/admin/gateway/status",
        headers: { host: "admin.example.test", cookie: "session=opaque" },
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
    }));
    const response = await harness({ getStatus }).invoke();
    expect(response?.statusCode).toBe(200);
    expect(response?.body).toEqual({
      enabled: true,
      lastSuccessAt: "2026-12-01T10:00:00.000Z",
      lastError: "REMOTE_UNAVAILABLE",
      pendingPush: 2,
      deadLetters: 1,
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
    const response = await harness({ getStatus }).invoke();
    expect(response?.statusCode).toBe(403);
  });
});
