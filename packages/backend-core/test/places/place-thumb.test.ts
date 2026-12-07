import { describe, expect, it, vi } from "vitest";

import {
  CommonsImportRefusedError,
  PlaceLookupUnavailableError,
  StaffAuthorizationError,
  createStaffPlaceOperations,
  photosFromCommons,
  placeFromNominatim,
  type PlaceHttpClient,
  type StaffPermissionId,
} from "../../src/index.js";

const agencyId = "abcdef12-3456-7abc-8def-000000000001";
const session = {
  sessionId: "staff-session-1",
  staffPrincipalId: "staff-principal-1",
  agencyId,
  authorizationEpoch: 2n,
  expiresAtEpochMs: Date.now() + 3_600_000,
  recentMfaVerifiedAtEpochMs: null,
};
const cookie = "staff-session-cookie";
const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
]);

const page = (title: string, overrides: Record<string, unknown> = {}) => ({
  query: {
    pages: {
      "1": {
        title,
        index: 1,
        imageinfo: [
          {
            url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Foto.jpg",
            thumburl:
              "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Foto.jpg/640px-Foto.jpg",
            descriptionurl: "https://commons.wikimedia.org/wiki/File:Foto.jpg",
            mime: "image/jpeg",
            width: 3000,
            height: 2000,
            extmetadata: { LicenseShortName: { value: "CC BY 4.0" } },
            ...overrides,
          },
        ],
      },
    },
  },
});

const build = (options: {
  readonly http: PlaceHttpClient;
  readonly permissions?: readonly StaffPermissionId[];
}) => {
  let now = 1_000_000;
  return createStaffPlaceOperations({
    http: options.http,
    userAgent: "TravelOS/0.1.0 (internal travel agency tool)",
    authorizationRepository: {
      getStaffAuthorizationSnapshot: vi.fn(async () => ({
        staffPrincipalId: session.staffPrincipalId,
        agencyId,
        membershipState: "ACTIVE" as const,
        authorizationEpoch: session.authorizationEpoch,
        assignments: (options.permissions ?? ["quote.view"]).map((permissionId) => ({
          agencyId,
          permissionId,
          scopeKind: "AGENCY" as const,
          organizationUnitId: null,
          accessLevel: "ALL" as const,
          active: true,
        })),
      })),
    },
    sessionResolver: { resolveStaffSession: vi.fn(async () => session) },
    clock: {
      now: () => now,
      sleep: async (milliseconds: number) => {
        now += milliseconds;
      },
    },
    nowEpochMs: () => Date.now(),
  });
};

describe("photo thumbnails served by this server", () => {
  it("re-resolves the title, downloads from the upload host, checks the bytes and caches the result", async () => {
    const getJson = vi.fn(async (_url: string, _headers: Readonly<Record<string, string>>) =>
      page("File:Foto.jpg"),
    );
    const getBytes = vi.fn(async (_url: string, _max: number) => PNG);
    const operations = build({ http: { getJson, getBytes } });
    const first = await operations.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" });
    expect(first.mime).toBe("image/png");
    const second = await operations.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" });
    expect(second).toBe(first);
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(getBytes).toHaveBeenCalledTimes(1);
    expect(getBytes.mock.calls[0]?.[0]).toMatch(/^https:\/\/upload\.wikimedia\.org\//u);
    expect(getBytes.mock.calls[0]?.[1]).toBeLessThanOrEqual(256 * 1024);
    expect(String(getJson.mock.calls[0]?.[0])).toContain("iiurlwidth=640");
  });

  it("refuses a file that is not free or not on the upload host, without downloading", async () => {
    const getBytes = vi.fn(async () => PNG);
    const paid = build({
      http: {
        getJson: async () =>
          page("File:Foto.jpg", { extmetadata: { LicenseShortName: { value: "CC BY-NC 4.0" } } }),
        getBytes,
      },
    });
    await expect(
      paid.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(CommonsImportRefusedError);
    const elsewhere = build({
      http: {
        getJson: async () => page("File:Foto.jpg", { thumburl: "https://evil.example.test/x.jpg" }),
        getBytes,
      },
    });
    await expect(
      elsewhere.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(CommonsImportRefusedError);
    expect(getBytes).not.toHaveBeenCalled();
  });

  it("answers LOOKUP_UNAVAILABLE for a thumbnail over 256 KB", async () => {
    const oversized = new Uint8Array(256 * 1024 + 1);
    oversized.set(PNG);
    const operations = build({
      http: {
        getJson: async () => page("File:Foto.jpg"),
        getBytes: async () => oversized,
      },
    });
    await expect(
      operations.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(PlaceLookupUnavailableError);
  });

  it("answers LOOKUP_UNAVAILABLE for bytes that are not a picture and for a failed download", async () => {
    const html = build({
      http: {
        getJson: async () => page("File:Foto.jpg"),
        getBytes: async () => new TextEncoder().encode("<html></html>"),
      },
    });
    await expect(
      html.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(PlaceLookupUnavailableError);
    const failing = build({
      http: {
        getJson: async () => page("File:Foto.jpg"),
        getBytes: async () => {
          throw new Error("upstream said something private");
        },
      },
    });
    await expect(
      failing.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(PlaceLookupUnavailableError);
  });

  it("needs quote.view and a valid title", async () => {
    const getJson = vi.fn(async () => page("File:Foto.jpg"));
    const denied = build({ http: { getJson, getBytes: async () => PNG }, permissions: [] });
    await expect(
      denied.readPhotoThumb(cookie, { fileTitle: "File:Foto.jpg" }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    const operations = build({ http: { getJson, getBytes: async () => PNG } });
    await expect(operations.readPhotoThumb(cookie, { fileTitle: "Foto.jpg" })).rejects.toThrow();
    expect(getJson).not.toHaveBeenCalled();
  });
});

describe("one odd upstream record never breaks the answer", () => {
  it("drops a Commons title longer than 240 characters and keeps the others", () => {
    const answer = {
      query: {
        pages: {
          "1": page(`File:${"x".repeat(300)}.jpg`).query.pages["1"],
          "2": { ...page("File:Boa.jpg").query.pages["1"], index: 2 },
        },
      },
    };
    expect(photosFromCommons(answer, 12).map((photo) => photo.fileTitle)).toEqual(["File:Boa.jpg"]);
  });

  it("cuts a place category to 120 characters", () => {
    const place = placeFromNominatim({
      osm_type: "node",
      osm_id: 5,
      lat: "1",
      lon: "2",
      class: "tourism",
      type: "t".repeat(400),
      name: "Hotel Longo",
    });
    expect(place?.category.length).toBe(120);
  });
});
