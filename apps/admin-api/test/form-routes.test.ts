import { describe, expect, it, vi } from "vitest";
import {
  OptimisticConflictError,
  RequestFormNotFoundError,
  RequestFormNotPublishedError,
  RequestFormSlugTakenError,
  StaffAuthorizationError,
  asOpaqueId,
  type RequestFormDetail,
  type RequestFormSummary,
  type StaffRequestFormOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import { defaultRequestFormDraft } from "@travelos/contracts/admin";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";
import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const formId = asOpaqueId("00000000-0000-7000-8000-000000000020");
const cookie = "session=opaque";

const draft = defaultRequestFormDraft("Pedido de viagem");

const detail = (overrides: Partial<RequestFormDetail> = {}): RequestFormDetail => ({
  formId,
  slug: "pedido-viagem",
  isAccepting: false,
  latestVersion: 0,
  lockVersion: 2n,
  draft,
  publishedVersion: null,
  ...overrides,
});

const summary = (overrides: Partial<RequestFormSummary> = {}): RequestFormSummary => ({
  formId,
  slug: "pedido-viagem",
  title: "Pedido de viagem",
  isAccepting: false,
  latestVersion: 0,
  lockVersion: 2n,
  updatedAt: new Date("2026-12-01T10:00:00.000Z"),
  ...overrides,
});

const makeOperations = (): {
  [Key in keyof StaffRequestFormOperations]: ReturnType<typeof vi.fn>;
} => ({
  listForms: vi.fn(),
  getForm: vi.fn(),
  createForm: vi.fn(),
  updateDraft: vi.fn(),
  publish: vi.fn(),
  unpublish: vi.fn(),
});

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const makeHarness = (formOperations: StaffRequestFormOperations | undefined) => {
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (path, handler) => handlers.set(`GET ${path}`, handler),
    post: (path, handler) => handlers.set(`POST ${path}`, handler),
    patch: (path, handler) => handlers.set(`PATCH ${path}`, handler),
    put: (path, handler) => handlers.set(`PUT ${path}`, handler),
  };
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    ...(formOperations === undefined ? {} : { formOperations }),
  });
  const invoke = async (
    key: string,
    options: {
      readonly body?: unknown;
      readonly params?: Readonly<Record<string, string | undefined>>;
      readonly headers?: Record<string, string | string[] | undefined>;
    } = {},
  ) => {
    const handler = handlers.get(key);
    if (handler === undefined) throw new Error(`Missing handler ${key}`);
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      headers: new Map<string, unknown>(),
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: unknown) {
        this.headers.set(name.toLowerCase(), value);
      },
      end() {},
      json(value: unknown) {
        this.body = value;
      },
    };
    let nextError: unknown;
    handler(
      {
        method: key.split(" ")[0] ?? "GET",
        url: "/api/admin/forms",
        originalUrl: "/api/admin/forms",
        headers: options.headers ?? sessionHeaders(),
        body: options.body,
        params: options.params ?? {},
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
  return { handlers, invoke };
};

const sessionHeaders = (extra: Record<string, string> = {}) => ({
  host: "admin.example.test",
  origin: "https://admin.example.test",
  cookie,
  ...extra,
});

const formHandlerKeys = (harness: { readonly handlers: ReadonlyMap<string, unknown> }) =>
  [...harness.handlers.keys()].filter((key) => key.includes("/api/admin/forms")).toSorted();

const ready = () => {
  const operations = makeOperations();
  return {
    operations,
    harness: makeHarness(operations as unknown as StaffRequestFormOperations),
  };
};

describe("Admin request form routes", () => {
  it("registers nothing when form operations are not composed", () => {
    expect(formHandlerKeys(makeHarness(undefined))).toEqual([]);
  });

  it("registers exactly the documented routes", () => {
    const { harness } = ready();
    expect(formHandlerKeys(harness)).toEqual(
      [
        "GET /api/admin/forms",
        "POST /api/admin/forms",
        "GET /api/admin/forms/:formId",
        "PUT /api/admin/forms/:formId/draft",
        "POST /api/admin/forms/:formId/publish",
        "POST /api/admin/forms/:formId/unpublish",
      ].toSorted(),
    );
  });

  it("lists forms with lock versions as strings and ISO timestamps", async () => {
    const { operations, harness } = ready();
    operations.listForms.mockResolvedValue([summary()]);
    const response = await harness.invoke("GET /api/admin/forms");
    expect(response.statusCode).toBe(200);
    expect(response.body).toEqual({
      forms: [
        {
          formId,
          slug: "pedido-viagem",
          title: "Pedido de viagem",
          isAccepting: false,
          latestVersion: 0,
          lockVersion: "2",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
    });
  });

  it("maps a permission denial on list to 403 without a body", async () => {
    const { operations, harness } = ready();
    operations.listForms.mockRejectedValueOnce(new StaffAuthorizationError("FORBIDDEN"));
    const response = await harness.invoke("GET /api/admin/forms");
    expect(response.statusCode).toBe(403);
    expect(response.body).toBeUndefined();
  });

  it("creates a form with a server-generated UUIDv7 and the standard draft", async () => {
    const { operations, harness } = ready();
    operations.createForm.mockResolvedValue(formId);
    const response = await harness.invoke("POST /api/admin/forms", {
      body: { slug: "pedido-viagem", title: "Pedido de viagem" },
    });
    expect(response.statusCode).toBe(200);
    const formIdSent = response.body as { formId: string };
    expect(formIdSent.formId).toMatch(/^[0-9a-f-]{36}$/u);
    expect(operations.createForm).toHaveBeenCalledWith(cookie, {
      formId: formIdSent.formId,
      slug: "pedido-viagem",
      draft,
    });
  });

  it("rejects an invalid slug or an extra key with 400 before any use case runs", async () => {
    const { operations, harness } = ready();
    const badSlug = await harness.invoke("POST /api/admin/forms", {
      body: { slug: "Com Espaços", title: "X" },
    });
    expect(badSlug.statusCode).toBe(400);
    const extra = await harness.invoke("POST /api/admin/forms", {
      body: { slug: "pedido", title: "X", extra: true },
    });
    expect(extra.statusCode).toBe(400);
    expect(operations.createForm).not.toHaveBeenCalled();
  });

  it("maps a taken slug to 409 SLUG_TAKEN", async () => {
    const { operations, harness } = ready();
    operations.createForm.mockRejectedValueOnce(new RequestFormSlugTakenError());
    const response = await harness.invoke("POST /api/admin/forms", {
      body: { slug: "pedido-viagem", title: "Outro" },
    });
    expect(response.statusCode).toBe(409);
    expect(response.body).toEqual({ error: "SLUG_TAKEN" });
  });

  it("returns one form with its draft and published version, and 404 for an unknown form", async () => {
    const { operations, harness } = ready();
    operations.getForm.mockResolvedValueOnce(
      detail({
        latestVersion: 1,
        isAccepting: true,
        publishedVersion: {
          version: 1,
          publishedAt: new Date("2026-12-01T11:00:00.000Z"),
          definition: { ...draft, formId, slug: "pedido-viagem", version: 1 },
        },
      }),
    );
    const found = await harness.invoke("GET /api/admin/forms/:formId", { params: { formId } });
    expect(found.statusCode).toBe(200);
    expect(found.body).toMatchObject({
      formId,
      lockVersion: "2",
      latestVersion: 1,
      publishedVersion: { version: 1, publishedAt: "2026-12-01T11:00:00.000Z" },
    });

    operations.getForm.mockRejectedValueOnce(new RequestFormNotFoundError());
    const missing = await harness.invoke("GET /api/admin/forms/:formId", { params: { formId } });
    expect(missing.statusCode).toBe(404);
  });

  it("rejects a malformed form id with 400", async () => {
    const { operations, harness } = ready();
    const response = await harness.invoke("GET /api/admin/forms/:formId", {
      params: { formId: "not-an-id" },
    });
    expect(response.statusCode).toBe(400);
    expect(operations.getForm).not.toHaveBeenCalled();
  });

  it("saves a valid draft with its expected lock version and returns the form", async () => {
    const { operations, harness } = ready();
    operations.updateDraft.mockResolvedValue(detail({ lockVersion: 3n }));
    const response = await harness.invoke("PUT /api/admin/forms/:formId/draft", {
      params: { formId },
      body: { expectedLockVersion: "2", draft },
    });
    expect(response.statusCode).toBe(200);
    expect(response.body).toMatchObject({ lockVersion: "3" });
    expect(operations.updateDraft).toHaveBeenCalledWith(cookie, formId, {
      expectedLockVersion: 2n,
      draft: expect.objectContaining({ title: "Pedido de viagem" }),
    });
  });

  it("rejects an invalid draft with 400 before any use case runs", async () => {
    const { operations, harness } = ready();
    const withoutPhone = {
      ...draft,
      fields: draft.fields.filter((field) => field.key !== "phone"),
    };
    const response = await harness.invoke("PUT /api/admin/forms/:formId/draft", {
      params: { formId },
      body: { expectedLockVersion: "2", draft: withoutPhone },
    });
    expect(response.statusCode).toBe(400);
    expect(operations.updateDraft).not.toHaveBeenCalled();
  });

  it("maps a stale draft to 409 STALE and a permission denial to 403", async () => {
    const { operations, harness } = ready();
    operations.updateDraft.mockRejectedValueOnce(new OptimisticConflictError());
    const stale = await harness.invoke("PUT /api/admin/forms/:formId/draft", {
      params: { formId },
      body: { expectedLockVersion: "1", draft },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.body).toEqual({ error: "STALE" });

    operations.updateDraft.mockRejectedValueOnce(new StaffAuthorizationError("FORBIDDEN"));
    const denied = await harness.invoke("PUT /api/admin/forms/:formId/draft", {
      params: { formId },
      body: { expectedLockVersion: "2", draft },
    });
    expect(denied.statusCode).toBe(403);
  });

  it("publishes with the expected lock version and maps a stale or unknown form", async () => {
    const { operations, harness } = ready();
    operations.publish.mockResolvedValueOnce(
      detail({ latestVersion: 1, isAccepting: true, lockVersion: 3n }),
    );
    const ok = await harness.invoke("POST /api/admin/forms/:formId/publish", {
      params: { formId },
      body: { expectedLockVersion: "2" },
    });
    expect(ok.statusCode).toBe(200);
    expect(operations.publish).toHaveBeenCalledWith(cookie, formId, { expectedLockVersion: 2n });

    operations.publish.mockRejectedValueOnce(new OptimisticConflictError());
    const stale = await harness.invoke("POST /api/admin/forms/:formId/publish", {
      params: { formId },
      body: { expectedLockVersion: "2" },
    });
    expect(stale.statusCode).toBe(409);

    operations.publish.mockRejectedValueOnce(new RequestFormNotFoundError());
    const missing = await harness.invoke("POST /api/admin/forms/:formId/publish", {
      params: { formId },
      body: { expectedLockVersion: "2" },
    });
    expect(missing.statusCode).toBe(404);
  });

  it("unpublishes and maps a form without any version to 409 NOT_PUBLISHED", async () => {
    const { operations, harness } = ready();
    operations.unpublish.mockResolvedValueOnce(
      detail({ isAccepting: false, latestVersion: 1, lockVersion: 4n }),
    );
    const ok = await harness.invoke("POST /api/admin/forms/:formId/unpublish", {
      params: { formId },
      body: { expectedLockVersion: "3" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toMatchObject({ isAccepting: false, latestVersion: 1 });

    operations.unpublish.mockRejectedValueOnce(new RequestFormNotPublishedError());
    const never = await harness.invoke("POST /api/admin/forms/:formId/unpublish", {
      params: { formId },
      body: { expectedLockVersion: "1" },
    });
    expect(never.statusCode).toBe(409);
    expect(never.body).toEqual({ error: "NOT_PUBLISHED" });
  });

  it("rejects a cross-origin write before any use case runs", async () => {
    const { operations, harness } = ready();
    const response = await harness.invoke("POST /api/admin/forms/:formId/publish", {
      params: { formId },
      headers: sessionHeaders({ origin: "https://evil.example.test" }),
      body: { expectedLockVersion: "2" },
    });
    expect(response.statusCode).toBe(403);
    expect(operations.publish).not.toHaveBeenCalled();
  });
});
