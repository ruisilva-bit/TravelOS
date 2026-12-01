import { describe, expect, it, vi } from "vitest";
import {
  DocumentIntegrityError,
  StaffAuthorizationError,
  TripDocumentError,
  asOpaqueId,
  type StaffDocumentOperations,
  type StaffTripOperations,
} from "@travelos/backend-core";
import type { AuthSurfacePolicy } from "@travelos/auth-adapters";
import { registerAdminRoutes, type AdminExpressApplication } from "../src/admin-routes.js";
import { attachmentDisposition } from "../src/document-routes.js";

const policy: AuthSurfacePolicy = {
  canonicalOrigin: "https://admin.example.test",
  expectedHost: "admin.example.test",
};
const ID = "00000000-0000-7000-8000-0000000000aa";
const DOC = "00000000-0000-7000-8000-0000000000bb";

type Handler = Parameters<AdminExpressApplication["get"]>[1];

const harness = (overrides: Partial<StaffDocumentOperations>) => {
  const handlers = new Map<string, Handler>();
  const application: AdminExpressApplication = {
    get: (path, handler) => handlers.set(`GET ${path}`, handler),
    post: (path, handler) => handlers.set(`POST ${path}`, handler),
    patch: () => undefined,
    put: () => undefined,
    delete: (path, handler) => handlers.set(`DELETE ${path}`, handler),
  };
  const operations = {
    readLeadTravellers: vi.fn(),
    downloadPersonDocument: vi.fn(),
    listTripDocuments: vi.fn(),
    uploadTripDocument: vi.fn(),
    downloadTripDocument: vi.fn(),
    deleteTripDocument: vi.fn(),
    publishTripDocuments: vi.fn(),
    unpublishTripDocuments: vi.fn(),
    ...overrides,
  } as unknown as StaffDocumentOperations;
  registerAdminRoutes(application, {
    policy,
    tripOperations: {} as StaffTripOperations,
    documentOperations: operations,
  });
  const invoke = async (
    key: string,
    options: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      origin?: boolean;
      contentType?: string;
    } = {},
  ) => {
    const handler = handlers.get(key);
    if (handler === undefined) throw new Error(`No handler for ${key}`);
    const headers: Record<string, string> = {};
    const response = {
      statusCode: 200,
      body: undefined as unknown,
      ended: undefined as Uint8Array | undefined,
      headers,
      status(code: number) {
        this.statusCode = code;
        return this;
      },
      setHeader(name: string, value: string | readonly string[]) {
        headers[name.toLowerCase()] = String(value);
      },
      end(bytes?: Uint8Array) {
        this.ended = bytes;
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
          ...(options.origin === true ? { origin: "https://admin.example.test" } : {}),
          ...(options.contentType === undefined ? {} : { "content-type": options.contentType }),
        },
        params: options.params ?? {},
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

describe("document downloads", () => {
  it("sends the decrypted bytes as a no-store attachment that browsers must not sniff", async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
    const { invoke } = harness({
      downloadPersonDocument: vi.fn(async () => ({
        filename: 'pas"sa\r\nporte.pdf',
        mime: "application/pdf",
        bytes,
      })),
    });
    const response = await invoke("GET /api/admin/documents/:documentId/download", {
      params: { documentId: DOC },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-disposition"]).toMatch(
      /^attachment; filename="[A-Za-z0-9._-]+"/u,
    );
    expect(response.headers["content-disposition"]).not.toMatch(/[\r\n]/u);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-type"]).toBe("application/pdf");
    expect(response.ended).toEqual(bytes);
  });

  it("answers 500 DOCUMENT_INTEGRITY without any bytes when the file failed its check", async () => {
    const { invoke } = harness({
      downloadPersonDocument: vi.fn(async () => {
        throw new DocumentIntegrityError();
      }),
    });
    const response = await invoke("GET /api/admin/documents/:documentId/download", {
      params: { documentId: DOC },
    });
    // The kind only: no message, no path, no bytes.
    expect(response.statusCode).toBe(500);
    expect(response.body).toEqual({ error: "DOCUMENT_INTEGRITY" });
    expect(response.ended).toBeUndefined();
  });

  it("refuses without traveller.view_sensitive and answers 404 for an unknown document", async () => {
    const denied = harness({
      downloadPersonDocument: vi.fn(async () => {
        throw new StaffAuthorizationError("FORBIDDEN");
      }),
    });
    const refusal = await denied.invoke("GET /api/admin/documents/:documentId/download", {
      params: { documentId: DOC },
    });
    expect(refusal.statusCode).toBe(403);
    expect(refusal.ended).toBeUndefined();

    const missing = harness({ downloadPersonDocument: vi.fn(async () => null) });
    expect(
      (
        await missing.invoke("GET /api/admin/documents/:documentId/download", {
          params: { documentId: DOC },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("builds a header-safe Content-Disposition", () => {
    expect(attachmentDisposition("Voucher é.pdf")).toBe(
      "attachment; filename=\"Voucher__.pdf\"; filename*=UTF-8''Voucher%20%C3%A9.pdf",
    );
  });
});

describe("trip documents routes", () => {
  it("uploads the raw body, rejects other bodies and maps file refusals", async () => {
    const created = {
      id: asOpaqueId(DOC),
      filename: "voucher.pdf",
      mime: "application/pdf",
      sizeBytes: 6,
      uploadedAt: "2026-12-01T10:00:00.000Z",
    };
    const upload = vi.fn(async () => created);
    const { invoke } = harness({ uploadTripDocument: upload });
    const ok = await invoke("POST /api/admin/trips/:tripId/documents", {
      params: { tripId: ID },
      query: { filename: "voucher.pdf" },
      body: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
      contentType: "application/pdf",
      origin: true,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.body).toEqual(created);
    expect(upload).toHaveBeenCalledWith("session=opaque", ID, {
      filename: "voucher.pdf",
      mime: "application/pdf",
      bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]),
    });

    // No raw body (an unsupported type was not parsed): 415, and the operation never runs.
    const html = await invoke("POST /api/admin/trips/:tripId/documents", {
      params: { tripId: ID },
      query: { filename: "x.html" },
      body: {},
      contentType: "text/html",
      origin: true,
    });
    expect(html.statusCode).toBe(415);
    expect(upload).toHaveBeenCalledTimes(1);

    // Cross-site writes need the canonical Origin.
    const noOrigin = await invoke("POST /api/admin/trips/:tripId/documents", {
      params: { tripId: ID },
      query: { filename: "voucher.pdf" },
      body: new Uint8Array([1]),
      contentType: "application/pdf",
    });
    expect(noOrigin.statusCode).toBe(403);

    const tooLarge = harness({
      uploadTripDocument: vi.fn(async () => {
        throw new TripDocumentError("INVALID_FILE", "TOO_LARGE");
      }),
    });
    const refused = await tooLarge.invoke("POST /api/admin/trips/:tripId/documents", {
      params: { tripId: ID },
      query: { filename: "x.pdf" },
      body: new Uint8Array([1]),
      contentType: "application/pdf",
      origin: true,
    });
    expect(refused.statusCode).toBe(413);
    expect(refused.body).toEqual({ error: "INVALID_FILE", reason: "TOO_LARGE" });
  });

  it("answers 409 for a publication that cannot happen yet", async () => {
    const { invoke } = harness({
      publishTripDocuments: vi.fn(async () => {
        throw new TripDocumentError("NO_DOCUMENTS");
      }),
    });
    const response = await invoke("POST /api/admin/trips/:tripId/documents/publish", {
      params: { tripId: ID },
      origin: true,
    });
    expect(response.statusCode).toBe(409);
    expect(response.body).toEqual({ error: "NO_DOCUMENTS" });
  });

  it("returns the one-time link and the message on publish, and reports activeLinks on list", async () => {
    const publish = vi.fn(async () => ({
      url: "https://site.example.test/p/#abc",
      expiresAt: "2027-01-01T00:00:00.000Z",
      message: { text: "t", mailtoUrl: "mailto:", whatsappUrl: "https://wa.me/" },
    }));
    const list = vi.fn(async () => ({ documents: [], activeLinks: 2 }));
    const { invoke } = harness({ publishTripDocuments: publish, listTripDocuments: list });
    const published = await invoke("POST /api/admin/trips/:tripId/documents/publish", {
      params: { tripId: ID },
      origin: true,
    });
    expect(published.statusCode).toBe(200);
    expect(published.body).toMatchObject({ url: "https://site.example.test/p/#abc" });
    const listing = await invoke("GET /api/admin/trips/:tripId/documents", {
      params: { tripId: ID },
    });
    expect(listing.body).toEqual({ documents: [], activeLinks: 2, published: true });
  });

  it("lists the travellers of a Lead, 404 when the Lead is unknown", async () => {
    const { invoke } = harness({ readLeadTravellers: vi.fn(async () => null) });
    const response = await invoke("GET /api/admin/leads/:leadId/travellers", {
      params: { leadId: ID },
    });
    expect(response.statusCode).toBe(404);
  });
});
