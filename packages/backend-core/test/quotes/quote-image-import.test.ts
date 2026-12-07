import { describe, expect, it, vi } from "vitest";

import {
  CommonsImportRefusedError,
  InputValidationError,
  PlaceLookupUnavailableError,
  QuoteImageRejectedError,
  StaffAuthorizationError,
  asOpaqueId,
  createStaffQuoteImageOperations,
  type DocumentFileStore,
  type QuoteImageRecord,
  type QuoteImageRepository,
  type StaffPermissionId,
  type StoredDocumentFile,
} from "../../src/index.js";

const agencyId = "abcdef12-3456-7abc-8def-000000000001";
const quoteId = "abcdef12-3456-7abc-8def-000000000004";
const session = {
  sessionId: "staff-session-1",
  staffPrincipalId: "staff-principal-1",
  agencyId,
  authorizationEpoch: 2n,
  expiresAtEpochMs: Date.now() + 3_600_000,
  recentMfaVerifiedAtEpochMs: null,
};
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x0c,
  0x80, 0, 0, 0x08, 0x40,
]);
const attribution = {
  author: "Ana Fotógrafa",
  licence: "CC BY-SA 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:Castelo.png",
};
const file = {
  fileTitle: "File:Castelo.png",
  downloadUrl:
    "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Castelo.png/1600px-Castelo.png",
  mime: "image/png" as const,
  width: 3200,
  height: 2000,
  attribution,
};

/** In-memory repository with the same outcome words as the CAS functions. */
const memoryRepository = () => {
  const rows = new Map<string, QuoteImageRecord>();
  const credits = new Map<string, unknown>();
  const repository = {
    listImages: vi.fn(async () => [...rows.values()]),
    readImage: vi.fn(async (_agency: unknown, _quote: unknown, id: { toString(): string }) => {
      const record = rows.get(String(id));
      return record === undefined
        ? null
        : {
            record,
            file: { storagePath: `${String(id)}.enc` } as unknown as StoredDocumentFile,
            sha256: "",
          };
    }),
    insertImage: vi.fn(
      async (
        _agency: unknown,
        _quote: unknown,
        image: { id: string; mime: "image/png"; width: number | null; height: number | null },
      ) => {
        rows.set(image.id, {
          id: image.id,
          quoteId,
          mime: image.mime,
          sizeBytes: 24,
          width: image.width,
          height: image.height,
          purpose: "REFERENCE",
          lineId: null,
          isCover: false,
          caption: null,
          position: rows.size,
          attribution: null,
          lockVersion: 0n,
          createdAt: "2026-12-07T10:00:00.000Z",
          updatedAt: "2026-12-07T10:00:00.000Z",
        });
        return "CREATED";
      },
    ),
    setAttribution: vi.fn(
      async (_agency: unknown, _quote: unknown, id: { toString(): string }, value: unknown) => {
        const key = String(id);
        if (!rows.has(key)) return "NOT_FOUND";
        credits.set(key, value);
        rows.set(key, { ...(rows.get(key) as QuoteImageRecord), attribution: value as never });
        return "UPDATED";
      },
    ),
    updateImage: vi.fn(
      async (
        _agency: unknown,
        _quote: unknown,
        id: { toString(): string },
        _version: bigint,
        patch: Record<string, unknown>,
      ) => {
        const key = String(id);
        const current = rows.get(key);
        if (current === undefined) return "NOT_FOUND";
        rows.set(key, {
          ...current,
          ...patch,
          lockVersion: current.lockVersion + 1n,
        } as QuoteImageRecord);
        return "UPDATED";
      },
    ),
    deleteImage: vi.fn(async (_agency: unknown, _quote: unknown, id: { toString(): string }) => {
      rows.delete(String(id));
      return "DELETED";
    }),
    readSharedImage: vi.fn(async () => null),
  };
  return {
    repository: repository as unknown as QuoteImageRepository,
    rows,
    credits,
    raw: repository,
  };
};

const memoryFileStore = () => {
  const stored = new Map<string, Uint8Array>();
  const store: DocumentFileStore = {
    put: vi.fn(async (id: string, bytes: Uint8Array) => {
      stored.set(id, bytes);
      return {
        storagePath: `${id}.enc`,
        encryptionIv: new Uint8Array(12),
        authTag: new Uint8Array(16),
        sha256: "0".repeat(64),
        sizeBytes: bytes.length,
      };
    }),
    read: vi.fn(async () => PNG),
    remove: vi.fn(async (path: string) => {
      stored.delete(path.replace(/\.enc$/u, ""));
    }),
  };
  return { store, stored };
};

const build = (options: {
  readonly commons?: Partial<{
    resolve: (title: string) => Promise<unknown>;
    download: (url: string, max: number) => Promise<Uint8Array>;
  }>;
  readonly permissions?: readonly StaffPermissionId[];
  readonly repository?: ReturnType<typeof memoryRepository>;
}) => {
  const memory = options.repository ?? memoryRepository();
  const files = memoryFileStore();
  let nextId = 0;
  const commons = {
    resolve: vi.fn(async () => file),
    download: vi.fn(async () => PNG),
    ...options.commons,
  };
  const granted = options.permissions ?? ["quote.edit", "quote.view"];
  const operations = createStaffQuoteImageOperations({
    repository: memory.repository,
    fileStore: files.store,
    newId: () => `abcdef12-3456-7abc-8def-0000000000${String(10 + nextId++).padStart(2, "0")}`,
    commons: commons as never,
    authorizationRepository: {
      getStaffAuthorizationSnapshot: vi.fn(async () => ({
        staffPrincipalId: session.staffPrincipalId,
        agencyId,
        membershipState: "ACTIVE" as const,
        authorizationEpoch: session.authorizationEpoch,
        assignments: granted.map((permissionId) => ({
          agencyId,
          permissionId,
          scopeKind: "AGENCY" as const,
          organizationUnitId: null,
          accessLevel: "ALL" as const,
          active: true,
        })),
      })),
    } as never,
    sessionResolver: { resolveStaffSession: vi.fn(async () => session) },
    nowEpochMs: () => Date.now(),
  });
  return { operations, memory, files, commons };
};

describe("importing a Commons picture", () => {
  it("stores the free picture as a PROPOSAL picture with its credits", async () => {
    const { operations, memory, commons } = build({});
    const record = await operations.importFromCommons(
      "cookie",
      asOpaqueId(quoteId),
      "File:Castelo.png",
    );
    expect(commons.resolve).toHaveBeenCalledWith("File:Castelo.png");
    expect(commons.download).toHaveBeenCalledWith(file.downloadUrl, 10 * 1024 * 1024);
    expect(record?.purpose).toBe("PROPOSAL");
    expect(record?.attribution).toEqual(attribution);
    expect(memory.rows.size).toBe(1);
  });

  it("refuses a title that is unknown or not free, and stores nothing", async () => {
    const { operations, memory, files } = build({ commons: { resolve: async () => null } });
    await expect(
      operations.importFromCommons("cookie", asOpaqueId(quoteId), "File:Privado.jpg"),
    ).rejects.toBeInstanceOf(CommonsImportRefusedError);
    expect(memory.rows.size).toBe(0);
    expect(files.store.put).not.toHaveBeenCalled();
  });

  it("takes the stored type from the downloaded bytes, not from the declared one", async () => {
    // A thumbnail of a JPEG or WebP original can come back as a PNG: the bytes decide.
    const jpegDeclared = { ...file, mime: "image/jpeg" as const };
    const { operations } = build({ commons: { resolve: async () => jpegDeclared } });
    const record = await operations.importFromCommons(
      "cookie",
      asOpaqueId(quoteId),
      "File:Castelo.png",
    );
    expect(record?.mime).toBe("image/png");
  });

  it("refuses bytes that are not a supported picture (magic bytes), and stores nothing", async () => {
    const { operations, memory } = build({
      commons: { download: async () => new TextEncoder().encode("<html>not a picture</html>") },
    });
    await expect(
      operations.importFromCommons("cookie", asOpaqueId(quoteId), "File:Castelo.png"),
    ).rejects.toBeInstanceOf(QuoteImageRejectedError);
    expect(memory.rows.size).toBe(0);
  });

  it("refuses an invalid title before any upstream call", async () => {
    const { operations, commons } = build({});
    await expect(
      operations.importFromCommons(
        "cookie",
        asOpaqueId(quoteId),
        "https://evil.example.test/x.png",
      ),
    ).rejects.toBeInstanceOf(InputValidationError);
    expect(commons.resolve).not.toHaveBeenCalled();
  });

  it("checks quote.edit before any upstream call", async () => {
    const { operations, commons } = build({ permissions: ["quote.view"] });
    await expect(
      operations.importFromCommons("cookie", asOpaqueId(quoteId), "File:Castelo.png"),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    expect(commons.resolve).not.toHaveBeenCalled();
  });

  it("passes an upstream failure through as unavailable and leaves nothing behind", async () => {
    const { operations, memory, files } = build({
      commons: {
        download: async () => {
          throw new PlaceLookupUnavailableError();
        },
      },
    });
    await expect(
      operations.importFromCommons("cookie", asOpaqueId(quoteId), "File:Castelo.png"),
    ).rejects.toBeInstanceOf(PlaceLookupUnavailableError);
    expect(memory.rows.size).toBe(0);
    expect(files.store.put).not.toHaveBeenCalled();
  });

  it("removes the row and the file when the credits cannot be written", async () => {
    const memory = memoryRepository();
    memory.raw.setAttribution.mockImplementationOnce(async () => {
      throw new Error("database went away");
    });
    const { operations, files } = build({ repository: memory });
    await expect(
      operations.importFromCommons("cookie", asOpaqueId(quoteId), "File:Castelo.png"),
    ).rejects.toThrow("database went away");
    expect(memory.rows.size).toBe(0);
    expect(files.store.remove).toHaveBeenCalled();
  });
});
