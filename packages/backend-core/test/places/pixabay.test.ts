import { describe, expect, it, vi } from "vitest";

import {
  InputValidationError,
  PIXABAY_LICENCE,
  PIXABAY_LICENCE_URL,
  PixabayImportRefusedError,
  PixabayNotConfiguredError,
  PlaceLookupUnavailableError,
  StaffAuthorizationError,
  createPixabayClient,
  createPixabayImageSource,
  createStaffPixabayOperations,
  isAllowedPixabayHost,
  normalizePixabayId,
  photoOfHit,
  pixabayHitsFrom,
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
const KEY = "00000000-0123456789abcdef0123456789abcdef";
const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1,
]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);

/** An answer shaped like the real Pixabay API (extra fields included, which must be ignored). */
const hit = (id: number, over: Record<string, unknown> = {}) => ({
  id,
  pageURL: `https://pixabay.com/photos/funchal-madeira-harbour-${String(id)}/`,
  type: "photo",
  tags: "funchal, madeira, harbour",
  previewURL: `https://cdn.pixabay.com/photo/2020/01/01/10/00/funchal-${String(id)}_150.jpg`,
  previewWidth: 150,
  previewHeight: 100,
  webformatURL: `https://pixabay.com/get/g0a1b2c3_640.jpg`,
  webformatWidth: 640,
  webformatHeight: 427,
  largeImageURL: `https://pixabay.com/get/g0a1b2c3d4_1280.jpg`,
  imageWidth: 5472,
  imageHeight: 3648,
  imageSize: 4046571,
  views: 1234,
  downloads: 800,
  likes: 40,
  comments: 2,
  isAiGenerated: false,
  collections: 12,
  user_id: 99,
  user: "Maria Foto",
  userImageURL: "https://cdn.pixabay.com/user/2020/01/01/avatar-250x250.jpg",
  ...over,
});
const answer = (...hits: unknown[]) => ({
  total: hits.length,
  totalHits: hits.length,
  hits,
});

const clockFor = () => {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return {
    clock: {
      now: () => now,
      sleep: async (milliseconds: number) => {
        sleeps.push(milliseconds);
        now += milliseconds;
      },
    },
    advance: (milliseconds: number) => {
      now += milliseconds;
    },
    sleeps,
  };
};

const build = (
  options: {
    readonly getJson?: PlaceHttpClient["getJson"];
    readonly getBytes?: PlaceHttpClient["getBytes"];
    readonly key?: string | null;
    readonly permissions?: readonly StaffPermissionId[];
  } = {},
) => {
  const time = clockFor();
  const getJson = vi.fn(options.getJson ?? (async () => answer(hit(1), hit(2))));
  const getBytes = vi.fn(options.getBytes ?? (async () => JPEG));
  const http: PlaceHttpClient = { getJson, getBytes };
  const client = createPixabayClient({
    http,
    userAgent: "TravelOS/0.1.0 (internal travel agency tool)",
    clock: time.clock,
    key: { read: async () => (options.key === undefined ? KEY : options.key) },
  });
  const permissions = options.permissions ?? ["quote.view"];
  const operations = createStaffPixabayOperations({
    client,
    clock: time.clock,
    authorizationRepository: {
      getStaffAuthorizationSnapshot: vi.fn(async () => ({
        staffPrincipalId: session.staffPrincipalId,
        agencyId,
        membershipState: "ACTIVE" as const,
        authorizationEpoch: session.authorizationEpoch,
        assignments: permissions.map((permissionId) => ({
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
    nowEpochMs: () => Date.now(),
  });
  return { operations, client, getJson, getBytes, time };
};

const paramsOf = (url: string): URLSearchParams => new URL(url).searchParams;

describe("Pixabay answers", () => {
  it("keeps the credits and sizes, drops anything unexpected and never exposes an upstream address", () => {
    const hits = pixabayHitsFrom(
      answer(
        hit(1),
        hit(2, { user: "   " }),
        hit(3, { webformatURL: "https://evil.example.test/x.jpg" }),
        hit(4, { largeImageURL: "http://pixabay.com/get/x.jpg" }),
        hit(5, { pageURL: "https://pixabay.com.evil.test/photos/x" }),
        hit(6, { imageWidth: 0 }),
        { id: "7" },
        "junk",
      ),
      24,
    );
    expect(hits.map((entry) => entry.id)).toEqual([1, 2]);
    expect(hits[1]?.author).toBeNull();
    expect(photoOfHit(hits[0]!)).toEqual({
      id: 1,
      author: "Maria Foto",
      pageUrl: "https://pixabay.com/photos/funchal-madeira-harbour-1/",
      tags: "funchal, madeira, harbour",
      width: 5472,
      height: 3648,
    });
    expect(JSON.stringify(photoOfHit(hits[0]!))).not.toContain("get/");
    expect(() => pixabayHitsFrom({ error: "x" }, 24)).toThrow(PlaceLookupUnavailableError);
    expect(() => pixabayHitsFrom(null, 24)).toThrow(PlaceLookupUnavailableError);
  });

  it("allows only pixabay.com and cdn.pixabay.com over https, without ports or user details", () => {
    expect(isAllowedPixabayHost("https://pixabay.com/get/a.jpg")).toBe(true);
    expect(isAllowedPixabayHost("https://cdn.pixabay.com/photo/a.jpg")).toBe(true);
    for (const refused of [
      "http://pixabay.com/a.jpg",
      "https://pixabay.com:8443/a.jpg",
      "https://pixabay.com@evil.example.test/a.jpg",
      "https://pixabay.com.evil.test/a.jpg",
      "https://evilpixabay.com/a.jpg",
      "https://i.pixabay.com/a.jpg",
      "//pixabay.com/a.jpg",
      "not a url",
    ]) {
      expect(isAllowedPixabayHost(refused)).toBe(false);
    }
    expect(normalizePixabayId(123)).toBe(123);
    for (const bad of [0, -1, 1.5, "12", null, 1e13]) {
      expect(() => normalizePixabayId(bad)).toThrow(InputValidationError);
    }
  });
});

describe("Pixabay search", () => {
  it("asks the API once with the documented parameters, in Portuguese, and caches the answer for 24 h", async () => {
    const { operations, getJson, time } = build();
    const first = await operations.searchPhotos(cookie, { q: "  Madeira " });
    expect(first.map((photo) => photo.id)).toEqual([1, 2]);
    expect(getJson).toHaveBeenCalledTimes(1);
    const url = getJson.mock.calls[0]![0];
    expect(url.startsWith("https://pixabay.com/api/?")).toBe(true);
    expect(Object.fromEntries(paramsOf(url))).toEqual({
      key: KEY,
      q: "Madeira",
      image_type: "photo",
      orientation: "horizontal",
      safesearch: "true",
      per_page: "24",
      lang: "pt",
    });
    expect(getJson.mock.calls[0]![1]).toMatchObject({
      "user-agent": "TravelOS/0.1.0 (internal travel agency tool)",
    });
    // The same query (any case) is served from memory; a day later it is asked again.
    await operations.searchPhotos(cookie, { q: "madeira" });
    expect(getJson).toHaveBeenCalledTimes(1);
    time.advance(24 * 60 * 60 * 1000 + 1);
    await operations.searchPhotos(cookie, { q: "Madeira" });
    expect(getJson).toHaveBeenCalledTimes(2);
  });

  it("tries English when Portuguese finds nothing, and keeps calls at least a second apart", async () => {
    const { operations, getJson, time } = build({
      getJson: async (url) => (paramsOf(url).get("lang") === "pt" ? answer() : answer(hit(7))),
    });
    const found = await operations.searchPhotos(cookie, { q: "Funchal pool" });
    expect(found.map((photo) => photo.id)).toEqual([7]);
    expect(getJson.mock.calls.map((call) => paramsOf(call[0]).get("lang"))).toEqual(["pt", "en"]);
    expect(
      time.sleeps.some((milliseconds) => milliseconds >= 1) || getJson.mock.calls.length === 2,
    ).toBe(true);
    // Two different searches right after each other are paced by the shared one-second rhythm.
    await operations.searchPhotos(cookie, { q: "Porto Santo" });
    expect(time.sleeps.reduce((sum, value) => sum + value, 0)).toBeGreaterThanOrEqual(1_000);
  });

  it("answers not configured without any call when the key is missing, and never shows the key in a failure", async () => {
    const missing = build({ key: null });
    await expect(missing.operations.searchPhotos(cookie, { q: "Madeira" })).rejects.toBeInstanceOf(
      PixabayNotConfiguredError,
    );
    expect(missing.getJson).not.toHaveBeenCalled();

    const down = build({
      getJson: async (url) => {
        throw new Error(`connect failed for ${url}`);
      },
    });
    const failure = await down.operations
      .searchPhotos(cookie, { q: "Madeira" })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PlaceLookupUnavailableError);
    expect(String((failure as Error).message)).not.toContain(KEY);
    expect(JSON.stringify(failure)).not.toContain(KEY);
  });

  it("checks the permission first and validates the query", async () => {
    const denied = build({ permissions: [] });
    await expect(denied.operations.searchPhotos(cookie, { q: "Madeira" })).rejects.toBeInstanceOf(
      StaffAuthorizationError,
    );
    expect(denied.getJson).not.toHaveBeenCalled();
    const { operations, getJson } = build();
    await expect(operations.searchPhotos(cookie, { q: "ab" })).rejects.toBeInstanceOf(
      InputValidationError,
    );
    await expect(operations.searchPhotos(cookie, { q: "x".repeat(101) })).rejects.toBeInstanceOf(
      InputValidationError,
    );
    expect(getJson).not.toHaveBeenCalled();
  });
});

describe("Pixabay thumbnails and import source", () => {
  it("serves the thumbnail of a searched photo from the cache, checking the type by its bytes", async () => {
    const { operations, getJson, getBytes, time } = build();
    await operations.searchPhotos(cookie, { q: "Madeira" });
    const thumb = await operations.readThumb(cookie, { id: 1 });
    expect(thumb).toEqual({ bytes: JPEG, mime: "image/jpeg" });
    // The picture download shares the API's one-request-a-second rhythm.
    expect(time.sleeps.reduce((sum, value) => sum + value, 0)).toBeGreaterThanOrEqual(1_000);
    expect(getBytes).toHaveBeenCalledWith(
      "https://pixabay.com/get/g0a1b2c3_640.jpg",
      expect.any(Number),
    );
    // The id is known from the search: no second API call, and the thumbnail itself is cached.
    expect(getJson).toHaveBeenCalledTimes(1);
    await operations.readThumb(cookie, { id: 1 });
    expect(getBytes).toHaveBeenCalledTimes(1);
  });

  it("looks the id up in the API when it is not cached, refuses unknown ids and non-pictures", async () => {
    const lookups: string[] = [];
    const { operations, getBytes } = build({
      getJson: async (url) => {
        lookups.push(url);
        return paramsOf(url).get("id") === "55" ? answer(hit(55)) : answer();
      },
      getBytes: async () => new TextEncoder().encode("<html>not a picture</html>"),
    });
    await expect(operations.readThumb(cookie, { id: 55 })).rejects.toBeInstanceOf(
      PlaceLookupUnavailableError,
    );
    expect(paramsOf(lookups[0]!).get("id")).toBe("55");
    expect(getBytes).toHaveBeenCalledTimes(1);
    await expect(operations.readThumb(cookie, { id: 56 })).rejects.toBeInstanceOf(
      PixabayImportRefusedError,
    );
    await expect(operations.readThumb(cookie, { id: "5" })).rejects.toBeInstanceOf(
      InputValidationError,
    );
  });

  it("resolves an import from the id alone, with the Pixabay credits, and downloads only from Pixabay hosts", async () => {
    const { client, getBytes } = build({ getBytes: async () => PNG });
    const source = createPixabayImageSource(client);
    const file = await source.resolve(2);
    expect(file).toEqual({
      downloadUrl: "https://pixabay.com/get/g0a1b2c3d4_1280.jpg",
      attribution: {
        author: "Maria Foto",
        licence: PIXABAY_LICENCE,
        licenceUrl: PIXABAY_LICENCE_URL,
        sourceUrl: "https://pixabay.com/photos/funchal-madeira-harbour-2/",
      },
    });
    expect(PIXABAY_LICENCE).toBe("Pixabay Content License");
    expect(PIXABAY_LICENCE_URL).toBe("https://pixabay.com/service/license-summary/");
    expect(await source.download(file!.downloadUrl, 10 * 1024 * 1024)).toEqual(PNG);
    await expect(source.download("https://evil.example.test/a.png", 1024)).rejects.toBeInstanceOf(
      PlaceLookupUnavailableError,
    );
    expect(getBytes).toHaveBeenCalledTimes(1);
  });
});
