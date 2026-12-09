import { catalogItem, MockCatalogApi } from "./catalog-fixtures.js";
import { QUOTE_ID } from "./quote-fixtures.js";
import type { MockQuoteApi } from "./quote-fixtures.js";

type Json = Record<string, unknown>;
export type Answer = [number, unknown];

export const place = (n: number, over: Json = {}): Json => ({
  osmId: `node/${String(1000 + n)}`,
  name: `Hotel Exemplo ${String(n)}`,
  category: "tourism=hotel",
  stars: 4,
  address: `Rua das Flores ${String(n)}, 9000-000 Funchal`,
  city: "Funchal",
  country: "PT",
  lat: 32.65,
  lon: -16.92,
  website: null,
  mapUrl: `https://www.openstreetmap.org/node/${String(1000 + n)}`,
  ...over,
});

export const photo = (n: number, over: Json = {}): Json => ({
  fileTitle: `File:Funchal vista ${String(n)}.jpg`,
  thumbUrl: `https://upload.wikimedia.org/thumb/${String(n)}.jpg`,
  fullUrl: `https://upload.wikimedia.org/full/${String(n)}.jpg`,
  width: 1600,
  height: 1200,
  mime: "image/jpeg",
  author: `Autora ${String(n)}`,
  licence: "CC BY-SA 4.0",
  licenceUrl: "https://creativecommons.org/licenses/by-sa/4.0/",
  sourceUrl: `https://commons.wikimedia.org/wiki/File:Funchal_vista_${String(n)}.jpg`,
  ...over,
});

export const pixabayPhoto = (n: number, over: Json = {}): Json => ({
  id: 1000 + n,
  author: `Fotógrafo ${String(n)}`,
  pageUrl: `https://pixabay.com/photos/funchal-madeira-${String(1000 + n)}/`,
  tags: "funchal, madeira, porto",
  width: 5472,
  height: 3648,
  ...over,
});

/** Synthetic place search, photo search, Commons import and catalog-from-place, layered on the quote mock. */
export class MockPlacesApi {
  places: Json[] = [place(1), place(2, { stars: null, address: null })];
  photos: Json[] = [photo(1), photo(2), photo(3)];
  /** When set, the next search answers with this status (and an error body). */
  placeStatus = 200;
  photoStatus = 200;
  pixabay: Json[] = [pixabayPhoto(1), pixabayPhoto(2), pixabayPhoto(3)];
  /** 503 answers PIXABAY_NOT_CONFIGURED (no key file), anything else but 200 answers LOOKUP_UNAVAILABLE. */
  pixabayStatus = 200;
  /** Pixabay ids whose import answers 422. */
  pixabayRefused = new Set<number>();
  /** File titles whose import answers 422. */
  refused = new Set<string>();
  readonly calls: { method: string; path: string; body: unknown }[] = [];
  readonly catalog: MockCatalogApi;

  constructor(readonly quotes: MockQuoteApi) {
    this.catalog = new MockCatalogApi(quotes);
  }

  count(prefix: string): number {
    return this.calls.filter((call) => call.path.startsWith(prefix)).length;
  }

  handle(method: string, url: string, body: unknown): Answer {
    const [path = ""] = url.split("?", 1);
    this.calls.push({ method, path: url, body });
    if (method === "GET" && path === "/api/admin/places/search") {
      return this.placeStatus === 200
        ? [200, { places: this.places }]
        : [this.placeStatus, { error: "LOOKUP_UNAVAILABLE" }];
    }
    if (method === "GET" && path === "/api/admin/places/photos") {
      return this.photoStatus === 200
        ? [200, { photos: this.photos }]
        : [this.photoStatus, { error: "LOOKUP_UNAVAILABLE" }];
    }
    if (method === "GET" && path === "/api/admin/places/pixabay") {
      if (this.pixabayStatus === 200) return [200, { photos: this.pixabay }];
      return [
        this.pixabayStatus,
        { error: this.pixabayStatus === 503 ? "PIXABAY_NOT_CONFIGURED" : "LOOKUP_UNAVAILABLE" },
      ];
    }
    if (method === "POST" && path === `/api/admin/quotes/${QUOTE_ID}/images/from-pixabay`) {
      const id = Number((body as Json).pixabayId);
      if (this.pixabayRefused.has(id)) return [422, { error: "PIXABAY_NOT_IMPORTABLE" }];
      const found = this.pixabay.find((entry) => entry["id"] === id);
      return [
        201,
        this.quotes.addImage({
          purpose: "PROPOSAL",
          attribution: {
            author: found?.["author"] ?? null,
            licence: "Pixabay Content License",
            licenceUrl: "https://pixabay.com/service/license-summary/",
            sourceUrl: found?.["pageUrl"] ?? null,
          },
        }),
      ];
    }
    if (method === "POST" && path === `/api/admin/quotes/${QUOTE_ID}/images/from-commons`) {
      const title = String((body as Json).fileTitle);
      if (this.refused.has(title)) return [422, { error: "COMMONS_NOT_IMPORTABLE" }];
      const found = this.photos.find((entry) => entry["fileTitle"] === title);
      return [
        201,
        this.quotes.addImage({
          purpose: "PROPOSAL",
          attribution: {
            author: found?.["author"] ?? null,
            licence: found?.["licence"] ?? "CC0",
            licenceUrl: found?.["licenceUrl"] ?? null,
            sourceUrl: found?.["sourceUrl"] ?? null,
          },
        }),
      ];
    }
    if (method === "POST" && path === "/api/admin/catalog/from-place") {
      const input = body as Json;
      const item = catalogItem(50 + this.catalog.items.length, {
        service: input["name"],
        netSupplierMinor: null,
        recommendedMinor: null,
        pvpMinor: null,
      });
      this.catalog.items.push(item);
      return [201, item];
    }
    return (
      this.catalog.handle(method, url, body) ?? this.quotes.handle(method, url, body) ?? [404, {}]
    );
  }
}

export const fetchFor =
  (api: MockPlacesApi) =>
  async (input: unknown, init?: RequestInit): Promise<Response> => {
    const answer = api.handle(
      init?.method ?? "GET",
      String(input),
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    );
    return new Response(answer[0] === 204 ? null : JSON.stringify(answer[1]), {
      status: answer[0],
      headers: { "content-type": "application/json" },
    });
  };
