import type { MockQuoteApi } from "./quote-fixtures.js";

export const LEAD_A = "019b0301-0000-7000-8000-000000000003";
export const LEAD_B = "019b0301-0000-7000-8000-000000000044";
export const COPY_ID = "019b0301-0000-7000-8000-000000000099";
export const TEMPLATE_ID = "019b0301-0000-7000-8000-000000000071";

type Json = Record<string, unknown>;

export const catalogItem = (n: number, over: Json = {}): Json => ({
  id: `019b0301-0000-7000-8000-0000000007${String(n).padStart(2, "0")}`,
  category: "ACCOMMODATION",
  service: "Hotel Miramar",
  supplierName: "Hotéis Exemplo",
  description: "Quarto duplo",
  netSupplierMinor: "40000",
  recommendedMinor: "46000",
  pvpMinor: "52000",
  currency: "EUR",
  details: { roomType: "Duplo", boardBasis: "Pequeno-almoço", location: "Funchal" },
  imageUrl: null,
  archived: false,
  useCount: 3,
  lastUsedAt: null,
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  lockVersion: "1",
  firstImageId: null,
  imageCount: 0,
  ...over,
});

/** Synthetic catalog, templates and reuse endpoints, layered on the quote mock. No real data. */
export class MockCatalogApi {
  items: Json[] = [
    catalogItem(1),
    catalogItem(2, {
      category: "TRANSFER",
      service: "Hotel transfer privado",
      details: null,
      netSupplierMinor: null,
      recommendedMinor: null,
      pvpMinor: null,
    }),
  ];
  templates: Json[] = [
    {
      id: TEMPLATE_ID,
      name: "Madeira 7 noites",
      createdAt: "2026-11-02T10:00:00.000Z",
      lineCount: 6,
      dayCount: 8,
    },
  ];
  suppliers = ["Madeira Hotels", "Madeira Transfers"];
  readonly calls: { method: string; path: string; body: unknown }[] = [];

  constructor(readonly quotes: MockQuoteApi) {}

  handle(method: string, url: string, body: unknown): [number, unknown] | null {
    const [path = "", query = ""] = url.split("?", 2);
    const params = new URLSearchParams(query);
    const b = (body ?? {}) as Json;
    const base = `/api/admin/quotes/${this.quotes.quote["id"] as string}`;
    const mine =
      path.startsWith("/api/admin/catalog") ||
      path.startsWith("/api/admin/quote-templates") ||
      path.endsWith("/from-catalog") ||
      path.endsWith("/catalog-images") ||
      path.endsWith("/save-to-catalog") ||
      (path.endsWith("/duplicate") && path.split("/").length === 6) ||
      path.endsWith("/save-as-template") ||
      path === "/api/admin/quotes/from-template";
    if (!mine) return null;
    this.calls.push({ method, path: url, body });
    if (method === "GET" && path === "/api/admin/catalog") {
      const q = (params.get("q") ?? "").toLowerCase();
      const category = params.get("category");
      return [
        200,
        {
          items: this.items.filter(
            (i) =>
              !i["archived"] &&
              (q === "" || String(i["service"]).toLowerCase().includes(q)) &&
              (category === null || i["category"] === category),
          ),
        },
      ];
    }
    if (method === "GET" && path === "/api/admin/catalog/suppliers") {
      const q = (params.get("q") ?? "").toLowerCase();
      return [200, { items: this.suppliers.filter((s) => s.toLowerCase().includes(q)) }];
    }
    if (method === "POST" && path === "/api/admin/catalog") {
      const item = catalogItem(this.items.length + 1, { ...b, id: undefined, lockVersion: "0" });
      item["id"] =
        `019b0301-0000-7000-8000-0000000007${String(this.items.length + 1).padStart(2, "0")}`;
      this.items.push(item);
      return [201, item];
    }
    const itemMatch = /^\/api\/admin\/catalog\/([^/]+)(\/archive)?$/u.exec(path);
    if (itemMatch !== null) {
      const item = this.items.find((i) => i["id"] === itemMatch[1]);
      if (item === undefined) return [404, {}];
      if (itemMatch[2] !== undefined) item["archived"] = true;
      else Object.assign(item, b);
      item["lockVersion"] = String(Number(item["lockVersion"]) + 1);
      return [200, item];
    }
    if (method === "POST" && path.endsWith("/from-catalog")) {
      const item = this.items.find((i) => i["id"] === b["catalogItemId"]);
      if (item === undefined) return [404, {}];
      const detail = this.quotes.append({
        section: b["sheet"],
        service: item["service"],
        category: item["category"],
        supplier: item["supplierName"],
      }) as Json;
      // A catalog item with pictures: `imagesSkipped` on the item stands for the ones that did not fit.
      const skipped = Number(item["imagesSkipped"] ?? 0);
      const unavailable = item["imagesUnavailable"] === true;
      const added = unavailable ? 0 : Number(item["imageCount"]) - skipped;
      return [
        201,
        item["imageCount"] === 0
          ? detail
          : {
              ...detail,
              imagesAdded: added,
              imagesSkipped: skipped,
              imagesUnavailable: unavailable,
            },
      ];
    }
    if (method === "POST" && path.endsWith("/catalog-images")) {
      const item = this.items.find((i) => i["id"] === b["catalogItemId"]);
      if (item === undefined) return [404, {}];
      const skipped = Number(item["imagesSkipped"] ?? 0);
      return [
        200,
        {
          imagesAdded:
            item["imagesUnavailable"] === true ? 0 : Number(item["imageCount"]) - skipped,
          imagesSkipped: skipped,
          imagesUnavailable: item["imagesUnavailable"] === true,
        },
      ];
    }
    if (method === "POST" && path.endsWith("/save-to-catalog")) return [201, catalogItem(9)];
    if (method === "POST" && path === `${base}/duplicate`) {
      const detail = this.quotes.detail() as { quote: Json };
      return [201, { ...detail, quote: { ...detail.quote, id: COPY_ID, state: "DRAFT" } }];
    }
    if (method === "POST" && path === `${base}/save-as-template`)
      return [
        201,
        {
          id: TEMPLATE_ID,
          name: b["name"],
          createdAt: "2026-12-04T10:00:00.000Z",
          lineCount: 9,
          dayCount: 8,
        },
      ];
    if (method === "GET" && path === "/api/admin/quote-templates")
      return [200, { items: this.templates }];
    if (method === "POST" && path.endsWith("/archive") && path.includes("quote-templates")) {
      this.templates = [];
      return [200, { archived: true }];
    }
    if (method === "POST" && path === "/api/admin/quotes/from-template") {
      const detail = this.quotes.detail() as { quote: Json };
      return [201, { ...detail, quote: { ...detail.quote, id: COPY_ID } }];
    }
    return [404, {}];
  }

  writes(): { method: string; path: string; body: unknown }[] {
    return this.calls.filter((c) => c.method !== "GET");
  }
}
