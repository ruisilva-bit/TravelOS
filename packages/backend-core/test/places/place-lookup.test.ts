import { describe, expect, it, vi } from "vitest";

import {
  InputValidationError,
  PlaceLookupUnavailableError,
  StaffAuthorizationError,
  type StaffPermissionId,
  attributionFromCommons,
  catalogDraftFromPlace,
  commonsImageFileFrom,
  createStaffPlaceOperations,
  isFreeLicence,
  normalizeCommonsFileTitle,
  normalizePlaceQuery,
  photosFromCommons,
  placeFromNominatim,
  hotelsFromPhoton,
  placeDetailsFromLookup,
  placesFromNominatim,
  stripHtml,
  type PlaceHttpClient,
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

const nominatimHotel = {
  osm_type: "node",
  osm_id: 123456,
  lat: "38.7169",
  lon: "-9.1399",
  class: "tourism",
  type: "hotel",
  name: "Hotel Lisboa Chiado",
  namedetails: { name: "Hotel Lisboa Chiado" },
  extratags: { stars: "4", website: "https://hotel.example.test/" },
  address: {
    road: "Rua do Carmo",
    house_number: "12",
    postcode: "1200-093",
    city: "Lisboa",
    country_code: "pt",
  },
};
const nominatimShop = {
  osm_type: "way",
  osm_id: 9,
  lat: "38.71",
  lon: "-9.14",
  class: "shop",
  type: "bakery",
  name: "Padaria",
  address: {},
};
const nominatimGuestHouse = {
  osm_type: "relation",
  osm_id: "77",
  lat: "41.15",
  lon: "-8.61",
  class: "tourism",
  type: "guest_house",
  name: "Casa Porto",
  extratags: { stars: "9", website: "http://insecure.example.test" },
  address: { town: "Porto", country_code: "pt" },
};

// Shapes captured from the real APIs (format=jsonv2 uses `category`, not `class`; Photon is GeoJSON).
const jsonv2Hotel = {
  place_id: 285180123,
  licence: "Data © OpenStreetMap contributors, ODbL 1.0. http://osm.org/copyright",
  osm_type: "relation",
  osm_id: 20431565,
  lat: "32.6438022",
  lon: "-16.9173420",
  category: "tourism",
  type: "hotel",
  place_rank: 30,
  addresstype: "tourism",
  name: "Pestana Casino Park",
  display_name:
    "Pestana Casino Park, Rua Imperatriz Dona Amélia, Funchal, Madeira, 9004-513, Portugal",
  address: {
    tourism: "Pestana Casino Park",
    road: "Rua Imperatriz Dona Amélia",
    city: "Funchal",
    postcode: "9004-513",
    country: "Portugal",
    country_code: "pt",
  },
  extratags: {
    layer: "1",
    website: "https://www.pestana.com/pt/pestana-casino-park-hotel/pages/home.aspx",
    stars: "5",
  },
  boundingbox: ["32.6428844", "32.6447217", "-16.9176526", "-16.9165743"],
};
const photonAnswer = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {
        osm_type: "R",
        osm_id: 20431565,
        osm_key: "tourism",
        osm_value: "hotel",
        type: "house",
        name: "Pestana Casino Park",
        street: "Rua Imperatriz Dona Amélia",
        city: "Funchal",
        state: "Madeira",
        country: "Portugal",
        postcode: "9004-513",
        countrycode: "PT",
      },
      geometry: { type: "Point", coordinates: [-16.917342, 32.6438022] },
    },
    {
      type: "Feature",
      properties: {
        osm_type: "N",
        osm_id: 77,
        osm_key: "shop",
        osm_value: "bakery",
        name: "Padaria",
      },
      geometry: { type: "Point", coordinates: [-16.9, 32.6] },
    },
    {
      type: "Feature",
      properties: {
        osm_type: "R",
        osm_id: 20431565,
        osm_key: "tourism",
        osm_value: "hotel",
        name: "Pestana Casino Park (duplicado)",
      },
      geometry: { type: "Point", coordinates: [-16.9, 32.6] },
    },
  ],
};

const unusedBytes = async (): Promise<Uint8Array> => {
  throw new Error("no download in this test");
};

const commonsPage = (overrides: Record<string, unknown> = {}, index = 0) => ({
  pageid: index + 1,
  ns: 6,
  index,
  title: `File:Foto ${index}.jpg`,
  imageinfo: [
    {
      url: "https://upload.wikimedia.org/wikipedia/commons/a/ab/Foto.jpg",
      thumburl: "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Foto.jpg/640px-Foto.jpg",
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Foto.jpg",
      mime: "image/jpeg",
      width: 3000,
      height: 2000,
      extmetadata: {
        LicenseShortName: { value: "CC BY-SA 4.0" },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" },
        Artist: { value: '<a href="https://example.test/u">Ana &amp; Rui</a>' },
      },
      ...overrides,
    },
  ],
});

const commonsAnswer = (pages: unknown[]) => ({
  batchcomplete: "",
  query: {
    pages: Object.fromEntries(pages.map((page, index) => [String(index + 1), page])),
  },
});

/** Query parameters of a built URL (the tests do not depend on the URL class). */
const paramsOf = (url: string): Record<string, string> =>
  Object.fromEntries(
    url
      .slice(url.indexOf("?") + 1)
      .split("&")
      .map((pair) => pair.split("=").map((part) => decodeURIComponent(part.replace(/\+/gu, " ")))),
  );

const permissionsFor = (permissions: readonly StaffPermissionId[]) => ({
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
});

/** A clock that only moves when the code sleeps, so pacing is observable without real waits. */
const fakeClock = () => {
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
    sleeps,
  };
};

const makeOperations = (options: {
  readonly http?: PlaceHttpClient;
  readonly permissions?: readonly StaffPermissionId[];
  readonly clock?: ReturnType<typeof fakeClock>;
  readonly cacheMaxEntries?: number;
}) => {
  const clock = options.clock ?? fakeClock();
  const getJson = vi.fn(async (url: string) =>
    url.startsWith("https://photon.komoot.io/")
      ? { type: "FeatureCollection", features: [] }
      : [nominatimHotel, nominatimShop, nominatimGuestHouse],
  );
  const http: PlaceHttpClient = options.http ?? { getJson, getBytes: unusedBytes };
  const operations = createStaffPlaceOperations({
    http,
    userAgent: "TravelOS/0.1.0 (internal travel agency tool)",
    authorizationRepository: permissionsFor(options.permissions ?? ["quote.view"]),
    sessionResolver: { resolveStaffSession: vi.fn(async () => session) },
    clock: clock.clock,
    nowEpochMs: () => Date.now(),
    ...(options.cacheMaxEntries === undefined ? {} : { cacheMaxEntries: options.cacheMaxEntries }),
  });
  return { operations, http, getJson, clock: clock.clock, sleeps: clock.sleeps };
};

describe("place query validation", () => {
  it("trims, collapses spaces and keeps 3 to 120 characters", () => {
    expect(normalizePlaceQuery("  Hotel   Lisboa  ")).toBe("Hotel Lisboa");
    expect(() => normalizePlaceQuery("ab")).toThrow(InputValidationError);
    expect(() => normalizePlaceQuery("   a  ")).toThrow(InputValidationError);
    expect(() => normalizePlaceQuery("x".repeat(121))).toThrow(InputValidationError);
    expect(() => normalizePlaceQuery(42)).toThrow(InputValidationError);
    expect(() => normalizePlaceQuery("Lisboa\u0000")).toThrow(InputValidationError);
  });
});

describe("Nominatim answers", () => {
  it("maps a place to the strict shape, with https websites only and stars 1-7", () => {
    const hotel = placeFromNominatim(nominatimHotel);
    expect(hotel).toEqual({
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
    });
    const guest = placeFromNominatim(nominatimGuestHouse);
    expect(guest?.stars).toBeNull();
    expect(guest?.website).toBeNull();
    expect(guest?.city).toBe("Porto");
  });

  it("drops results without a name or with bad coordinates", () => {
    expect(placeFromNominatim({ ...nominatimHotel, name: "", namedetails: {} })).toBeNull();
    expect(placeFromNominatim({ ...nominatimHotel, lat: "91" })).toBeNull();
    expect(placeFromNominatim({ ...nominatimHotel, osm_type: "planet" })).toBeNull();
    expect(placeFromNominatim("nope")).toBeNull();
  });

  it("keeps only lodging for kind hotel and caps the list", () => {
    const hotels = placesFromNominatim(
      [nominatimShop, nominatimHotel, nominatimGuestHouse],
      "hotel",
      8,
    );
    expect(hotels.map((place) => place.osmId)).toEqual(["node/123456", "relation/77"]);
    expect(placesFromNominatim([nominatimShop, nominatimHotel], "place", 8)).toHaveLength(2);
    const many = Array.from({ length: 12 }, (_, index) => ({
      ...nominatimHotel,
      osm_id: index + 1,
    }));
    expect(placesFromNominatim(many, "hotel", 8)).toHaveLength(8);
  });
});

describe("real answer shapes", () => {
  it("reads a Nominatim jsonv2 hotel, whose key is `category`, not `class`", () => {
    const hotels = placesFromNominatim(
      [jsonv2Hotel, { ...jsonv2Hotel, osm_id: 2, category: "shop", type: "bakery", extratags: {} }],
      "hotel",
      8,
    );
    expect(hotels).toHaveLength(1);
    expect(hotels[0]).toMatchObject({
      osmId: "relation/20431565",
      category: "tourism=hotel",
      stars: 5,
      address: "Rua Imperatriz Dona Amélia, 9004-513 Funchal",
      country: "PT",
    });
  });

  it("reads Photon features: type letters become node/way/relation, lodging only, deduplicated", () => {
    const hotels = hotelsFromPhoton(photonAnswer, 8);
    expect(hotels).toEqual([
      {
        osmId: "relation/20431565",
        name: "Pestana Casino Park",
        category: "tourism=hotel",
        stars: null,
        address: "Rua Imperatriz Dona Amélia, 9004-513 Funchal",
        city: "Funchal",
        country: "PT",
        lat: 32.6438022,
        lon: -16.917342,
        website: null,
        mapUrl: "https://www.openstreetmap.org/relation/20431565",
      },
    ]);
    expect(hotelsFromPhoton({ features: "x" }, 8)).toEqual([]);
    expect(hotelsFromPhoton(null, 8)).toEqual([]);
  });

  it("takes details only from the lookup of the same place", () => {
    expect(placeDetailsFromLookup([jsonv2Hotel], "relation/20431565").stars).toBe(5);
    expect(placeDetailsFromLookup([jsonv2Hotel], "node/1")).toEqual({ stars: null, website: null });
    expect(placeDetailsFromLookup([], "node/1")).toEqual({ stars: null, website: null });
  });

  it("accepts a real Commons answer, whose thumbnails live on thumb.wikimedia.org", () => {
    const host =
      "https://upload.wikimedia.org/wikipedia/commons/9/97/Pestana_Casino_Park_Hotel%2C_Madeira_%2816401781529%29.jpg";
    const answer = {
      batchcomplete: "",
      continue: { gsroffset: 2, continue: "gsroffset||" },
      query: {
        pages: {
          "41136843": {
            pageid: 41136843,
            ns: 6,
            title: "File:Pestana Casino Park Hotel, Madeira (16401781529).jpg",
            index: 2,
            imagerepository: "local",
            imageinfo: [
              {
                size: 452748,
                width: 1024,
                height: 683,
                thumburl:
                  "https://thumb.wikimedia.org/wikipedia/commons/thumb/9/97/Pestana_Casino_Park_Hotel%2C_Madeira_%2816401781529%29.jpg/960px-Pestana_Casino_Park_Hotel%2C_Madeira_%2816401781529%29.jpg?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=thumbnail",
                thumbwidth: 640,
                thumbheight: 427,
                url: `${host}?utm_source=commons.wikimedia.org&utm_campaign=imageinfo&utm_content=original`,
                descriptionurl:
                  "https://commons.wikimedia.org/wiki/File:Pestana_Casino_Park_Hotel,_Madeira_(16401781529).jpg",
                extmetadata: {
                  Artist: {
                    value:
                      '<a rel="nofollow" class="external text" href="https://www.flickr.com/people/1">www.GlynLowe.com</a> from Hamburg, Germany',
                    source: "commons-desc-page",
                  },
                  LicenseShortName: { value: "CC BY 2.0", source: "commons-desc-page", hidden: "" },
                  LicenseUrl: {
                    value: "https://creativecommons.org/licenses/by/2.0",
                    source: "commons-desc-page",
                  },
                },
                mime: "image/jpeg",
              },
            ],
          },
        },
      },
    };
    const photos = photosFromCommons(answer, 12);
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({
      licence: "CC BY 2.0",
      author: "www.GlynLowe.com from Hamburg, Germany",
      mime: "image/jpeg",
    });
    expect(photos[0]?.thumbUrl.startsWith("https://thumb.wikimedia.org/")).toBe(true);
    expect(
      commonsImageFileFrom(answer, "File:Pestana Casino Park Hotel, Madeira (16401781529).jpg")
        ?.mime,
    ).toBe("image/jpeg");
  });
});

describe("Commons photos", () => {
  it("keeps free licences only and strips the artist HTML", () => {
    const photos = photosFromCommons(
      commonsAnswer([
        commonsPage({}, 0),
        commonsPage({ extmetadata: { LicenseShortName: { value: "CC BY-NC-SA 3.0" } } }, 1),
        commonsPage({ extmetadata: { LicenseShortName: { value: "All rights reserved" } } }, 2),
        commonsPage({ extmetadata: { LicenseShortName: { value: "CC0" } } }, 3),
      ]),
      12,
    );
    expect(photos.map((photo) => photo.licence)).toEqual(["CC BY-SA 4.0", "CC0"]);
    expect(photos[0]?.author).toBe("Ana & Rui");
    expect(photos[0]?.thumbUrl).toContain("/thumb/");
  });

  it("drops non-image types and anything outside the Wikimedia upload host", () => {
    expect(photosFromCommons(commonsAnswer([commonsPage({ mime: "image/gif" }, 0)]), 12)).toEqual(
      [],
    );
    expect(
      photosFromCommons(
        commonsAnswer([commonsPage({ thumburl: "https://evil.example.test/x.jpg" }, 0)]),
        12,
      ),
    ).toEqual([]);
    expect(
      photosFromCommons(
        commonsAnswer([commonsPage({ url: "http://upload.wikimedia.org/x.jpg" }, 0)]),
        12,
      ),
    ).toEqual([]);
  });

  it("recognises the free licence names", () => {
    expect(isFreeLicence("CC BY 2.0")).toBe(true);
    expect(isFreeLicence("CC BY-SA 3.0")).toBe(true);
    expect(isFreeLicence("Public domain")).toBe(true);
    expect(isFreeLicence("CC BY-NC 4.0")).toBe(false);
    expect(isFreeLicence("CC BY-ND 4.0")).toBe(false);
    expect(isFreeLicence("GFDL")).toBe(false);
  });

  it("builds attribution from the metadata and refuses a non-free licence", () => {
    const attribution = attributionFromCommons({
      info: { descriptionurl: "https://commons.wikimedia.org/wiki/File:X.jpg" },
      metadata: {
        LicenseShortName: { value: "CC BY 4.0" },
        Artist: { value: "<b>Joana</b>" },
      },
    });
    expect(attribution).toEqual({
      author: "Joana",
      licence: "CC BY 4.0",
      licenceUrl: null,
      sourceUrl: "https://commons.wikimedia.org/wiki/File:X.jpg",
    });
    expect(
      attributionFromCommons({ info: {}, metadata: { LicenseShortName: { value: "GFDL" } } }),
    ).toBeNull();
    expect(stripHtml("<i>A &lt;b&gt; &#39;x&#39;</i>")).toBe("A <b> 'x'");
  });

  it("validates the title of a file to import", () => {
    expect(normalizeCommonsFileTitle(" File:Praia.jpg ")).toBe("File:Praia.jpg");
    expect(() => normalizeCommonsFileTitle("Praia.jpg")).toThrow(InputValidationError);
    expect(() => normalizeCommonsFileTitle("File:a\nb.jpg")).toThrow(InputValidationError);
  });
});

describe("place operations", () => {
  it("checks quote.view before any outbound call", async () => {
    const { operations, getJson } = makeOperations({
      permissions: [],
    });
    await expect(
      operations.searchPlaces(cookie, { q: "Lisboa", kind: "hotel" }),
    ).rejects.toBeInstanceOf(StaffAuthorizationError);
    expect(getJson).not.toHaveBeenCalled();
  });

  it("sends only the typed query with the identifying user agent and no customer data", async () => {
    const { operations, getJson } = makeOperations({});
    const places = await operations.searchPlaces(cookie, { q: " Hotel Lisboa ", kind: "hotel" });
    expect(places.map((place) => place.name)).toEqual(["Hotel Lisboa Chiado", "Casa Porto"]);
    // Photon finds nothing here, so the second call is the Nominatim fallback.
    expect(getJson.mock.calls[0]?.[0].startsWith("https://photon.komoot.io/api/?")).toBe(true);
    const [url, headers] = getJson.mock.calls[1] as unknown as [string, Record<string, string>];
    expect(url.startsWith("https://nominatim.openstreetmap.org/search?")).toBe(true);
    expect(paramsOf(url)["q"]).toBe("Hotel Lisboa");
    expect(paramsOf(url)["layer"]).toBe("poi");
    expect(paramsOf(url)["limit"]).toBe("8");
    expect(paramsOf(url)["accept-language"]).toBe("pt-PT");
    expect(headers["user-agent"]).toBe("TravelOS/0.1.0 (internal travel agency tool)");
  });

  it("uses Photon first for hotels, with the lodging tags and the identifying user agent", async () => {
    const getJson = vi.fn(async () => photonAnswer);
    const { operations } = makeOperations({ http: { getJson, getBytes: unusedBytes } });
    const places = await operations.searchPlaces(cookie, {
      q: "Pestana Casino Park",
      kind: "hotel",
    });
    expect(getJson).toHaveBeenCalledTimes(1);
    const [url, headers] = getJson.mock.calls[0] as unknown as [string, Record<string, string>];
    expect(url.startsWith("https://photon.komoot.io/api/?")).toBe(true);
    expect(url.match(/osm_tag=/gu)?.length).toBe(6);
    expect(url).toContain("osm_tag=tourism%3Ahotel");
    expect(url).toContain("osm_tag=leisure%3Aresort");
    expect(headers["user-agent"]).toBe("TravelOS/0.1.0 (internal travel agency tool)");
    expect(places.map((place) => [place.osmId, place.name])).toEqual([
      ["relation/20431565", "Pestana Casino Park"],
    ]);
  });

  it("falls back to Nominatim when Photon is down, and fails only when both are", async () => {
    const getJson = vi.fn(async (url: string): Promise<unknown> => {
      if (url.startsWith("https://photon.komoot.io/")) throw new Error("photon down");
      return [jsonv2Hotel];
    });
    const { operations } = makeOperations({ http: { getJson, getBytes: unusedBytes } });
    const places = await operations.searchPlaces(cookie, { q: "Pestana", kind: "hotel" });
    expect(places.map((place) => place.name)).toEqual(["Pestana Casino Park"]);
    const both = makeOperations({
      http: {
        getJson: vi.fn(async () => {
          throw new Error("down");
        }),
        getBytes: unusedBytes,
      },
    });
    await expect(
      both.operations.searchPlaces(cookie, { q: "Pestana", kind: "hotel" }),
    ).rejects.toBeInstanceOf(PlaceLookupUnavailableError);
  });

  it("does not use Photon for places, only for hotels", async () => {
    const { operations, getJson } = makeOperations({});
    await operations.searchPlaces(cookie, { q: "Porto" });
    expect(getJson).toHaveBeenCalledTimes(1);
    expect(getJson.mock.calls[0]?.[0].startsWith("https://nominatim.openstreetmap.org/")).toBe(
      true,
    );
  });

  it("looks up stars and website of a chosen hotel, cached, and never fails the caller", async () => {
    const getJson = vi.fn(async (_url: string) => [jsonv2Hotel]);
    const { operations } = makeOperations({ http: { getJson, getBytes: unusedBytes } });
    const details = await operations.placeDetails(cookie, { osmId: "relation/20431565" });
    expect(details).toEqual({
      stars: 5,
      website: "https://www.pestana.com/pt/pestana-casino-park-hotel/pages/home.aspx",
    });
    const url = getJson.mock.calls[0]?.[0] as string;
    expect(url.startsWith("https://nominatim.openstreetmap.org/lookup?")).toBe(true);
    expect(paramsOf(url)["osm_ids"]).toBe("R20431565");
    await operations.placeDetails(cookie, { osmId: "relation/20431565" });
    expect(getJson).toHaveBeenCalledTimes(1);
    await expect(operations.placeDetails(cookie, { osmId: "node/1; drop" })).rejects.toBeInstanceOf(
      InputValidationError,
    );
    const failing = makeOperations({
      http: {
        getJson: vi.fn(async () => {
          throw new Error("down");
        }),
        getBytes: unusedBytes,
      },
    });
    expect(await failing.operations.placeDetails(cookie, { osmId: "node/5" })).toEqual({
      stars: null,
      website: null,
    });
  });

  it("caches a place answer for a day, ignoring case and accents", async () => {
    const { operations, getJson } = makeOperations({});
    await operations.searchPlaces(cookie, { q: "Évora Hotel" });
    await operations.searchPlaces(cookie, { q: "evora hotel" });
    expect(getJson).toHaveBeenCalledTimes(1);
  });

  it("drops the oldest cached answer when the cache is full", async () => {
    const { operations, getJson } = makeOperations({ cacheMaxEntries: 2 });
    await operations.searchPlaces(cookie, { q: "Porto" });
    await operations.searchPlaces(cookie, { q: "Braga" });
    await operations.searchPlaces(cookie, { q: "Faro" });
    expect(getJson).toHaveBeenCalledTimes(3);
    // Porto was the oldest entry and is gone; Braga and Faro are still cached.
    await operations.searchPlaces(cookie, { q: "Braga" });
    await operations.searchPlaces(cookie, { q: "Faro" });
    expect(getJson).toHaveBeenCalledTimes(3);
    await operations.searchPlaces(cookie, { q: "Porto" });
    expect(getJson).toHaveBeenCalledTimes(4);
  });

  it("paces Nominatim to one request per second across callers", async () => {
    const { operations, getJson, sleeps } = makeOperations({});
    await Promise.all([
      operations.searchPlaces(cookie, { q: "Porto" }),
      operations.searchPlaces(cookie, { q: "Braga" }),
      operations.searchPlaces(cookie, { q: "Faro" }),
    ]);
    expect(getJson).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1000, 1000]);
  });

  it("turns any upstream failure into PlaceLookupUnavailableError without its text", async () => {
    const failing: PlaceHttpClient = {
      getBytes: unusedBytes,
      getJson: vi.fn(async () => {
        throw new Error("secret upstream body with token=abc");
      }),
    };
    const { operations } = makeOperations({ http: failing });
    const error = await operations
      .searchPlaces(cookie, { q: "Porto" })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PlaceLookupUnavailableError);
    expect(String((error as Error).message)).not.toContain("token");
  });

  it("refuses a non-array place answer as unavailable", async () => {
    const { operations } = makeOperations({
      http: { getBytes: unusedBytes, getJson: vi.fn(async () => ({ error: "rate" })) },
    });
    await expect(operations.searchPlaces(cookie, { q: "Porto" })).rejects.toBeInstanceOf(
      PlaceLookupUnavailableError,
    );
  });

  it("searches photos with the free-bitmap filter and returns only free pictures", async () => {
    const getJson = vi.fn(async () =>
      commonsAnswer([commonsPage({}, 0), commonsPage({ mime: "image/gif" }, 1)]),
    );
    const { operations } = makeOperations({ http: { getBytes: unusedBytes, getJson } });
    const photos = await operations.searchPhotos(cookie, { q: "Castelo de Almourol" });
    expect(photos).toHaveLength(1);
    const [url] = getJson.mock.calls[0] as unknown as [string];
    expect(url.startsWith("https://commons.wikimedia.org/w/api.php?")).toBe(true);
    expect(paramsOf(url)["gsrsearch"]).toBe("Castelo de Almourol filetype:bitmap");
    expect(paramsOf(url)["iiurlwidth"]).toBe("640");
  });

  it("refuses a Commons answer that carries an error", async () => {
    const { operations } = makeOperations({
      http: { getBytes: unusedBytes, getJson: vi.fn(async () => ({ error: { code: "x" } })) },
    });
    await expect(operations.searchPhotos(cookie, { q: "Castelo" })).rejects.toBeInstanceOf(
      PlaceLookupUnavailableError,
    );
  });
});

describe("catalog draft of a place", () => {
  it("uses the name as service, the stars, address, city and links as description, and the address as location", () => {
    expect(
      catalogDraftFromPlace({
        name: "Hotel Lisboa Chiado",
        stars: 4,
        address: "Rua do Carmo 12, 1200-093 Lisboa",
        city: "Lisboa",
        website: "https://hotel.example.test/",
        mapUrl: "https://www.openstreetmap.org/node/123456",
      }),
    ).toEqual({
      category: "ACCOMMODATION",
      service: "Hotel Lisboa Chiado",
      description:
        "4★ · Rua do Carmo 12, 1200-093 Lisboa · Lisboa · https://hotel.example.test/ · https://www.openstreetmap.org/node/123456",
      details: { location: "Rua do Carmo 12, 1200-093 Lisboa" },
    });
  });

  it("falls back to the city for the location and leaves empty parts out", () => {
    expect(catalogDraftFromPlace({ name: "Casa Porto", city: "Porto" })).toEqual({
      category: "ACCOMMODATION",
      service: "Casa Porto",
      description: "Porto",
      details: { location: "Porto" },
    });
    expect(catalogDraftFromPlace({ name: "Sem dados", stars: null, address: "" })).toEqual({
      category: "ACCOMMODATION",
      service: "Sem dados",
      description: null,
      details: null,
    });
  });
});
