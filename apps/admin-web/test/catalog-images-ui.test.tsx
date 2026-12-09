// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CatalogSettingsView } from "../src/catalog/catalog-settings-view.js";
import { PermissionsProvider } from "../src/permissions.js";
import { catalogItem } from "./catalog-fixtures.js";
import { clipboardWith, pngFile } from "./gallery-fixtures.js";
import { photo, pixabayPhoto } from "./places-fixtures.js";

type Json = Record<string, unknown>;

const ITEM_ID = "019b0301-0000-7000-8000-000000000701";
const imagesPath = `/api/admin/catalog/${ITEM_ID}/images`;

const image = (n: number, over: Json = {}): Json => ({
  id: `019b0301-0000-7000-8000-0000000008${String(n).padStart(2, "0")}`,
  catalogItemId: ITEM_ID,
  mime: "image/png",
  sizeBytes: 4,
  width: 1,
  height: 1,
  caption: null,
  position: n - 1,
  attribution: null,
  lockVersion: "0",
  createdAt: "2026-12-07T10:00:00.000Z",
  updatedAt: "2026-12-07T10:00:00.000Z",
  ...over,
});

/** The catalog list and the pictures of its one item, in memory. */
class MockCatalogImages {
  images: Json[];
  readonly calls: { method: string; path: string; body: unknown; type: string | null }[] = [];
  constructor(count: number) {
    this.images = Array.from({ length: count }, (_, index) => image(index + 1));
  }
  item(): Json {
    return catalogItem(1, {
      imageCount: this.images.length,
      firstImageId: this.images[0]?.["id"] ?? null,
    });
  }
  handle(method: string, path: string, init?: RequestInit): [number, unknown] {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : init?.body;
    const type = new Headers(init?.headers).get("content-type");
    this.calls.push({ method, path, body, type });
    if (path.startsWith("/api/admin/catalog?")) return [200, { items: [this.item()] }];
    if (path.startsWith("/api/admin/places/pixabay?")) {
      return [200, { photos: [pixabayPhoto(1), pixabayPhoto(2)] }];
    }
    if (path.startsWith("/api/admin/places/photos?")) return [200, { photos: [photo(1)] }];
    if (method === "POST" && /\/from-(pixabay|commons)$/u.test(path)) {
      const credited = path.endsWith("pixabay")
        ? { author: "Fotógrafo 1", licence: "Pixabay Content License" }
        : { author: "Autora 1", licence: "CC BY-SA 4.0" };
      const created = image(this.images.length + 1, {
        attribution: { ...credited, licenceUrl: null, sourceUrl: null },
      });
      this.images.push(created);
      return [201, created];
    }
    if (path === imagesPath && method === "GET") return [200, { images: this.images }];
    if (path === imagesPath && method === "POST") {
      const created = image(this.images.length + 1);
      this.images.push(created);
      return [201, created];
    }
    const match = new RegExp(`^${imagesPath}/([^/?]+)(/content)?`, "u").exec(path);
    const found = this.images.find((entry) => entry["id"] === match?.[1]);
    if (match === null || found === undefined) return [404, {}];
    if (match[2] !== undefined) return [200, {}];
    if (method === "DELETE") {
      this.images = this.images.filter((entry) => entry !== found);
      return [204, null];
    }
    Object.assign(found, body, { lockVersion: String(Number(found["lockVersion"]) + 1) });
    delete found["expectedLockVersion"];
    return [200, found];
  }
  writes() {
    return this.calls.filter((call) => call.method !== "GET");
  }
}

let api: MockCatalogImages;

const install = (count: number): void => {
  api = new MockCatalogImages(count);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const [status, payload] = api.handle(init?.method ?? "GET", String(input), init);
      return new Response(status === 204 ? null : JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
};

const openDialog = async (count: number): Promise<HTMLElement> => {
  install(count);
  render(
    <PermissionsProvider permissions={["quote.view", "quote.edit"]}>
      <CatalogSettingsView onAuthenticationRequired={vi.fn()} />
    </PermissionsProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Editar Hotel Miramar" }));
  const dialog = await screen.findByRole("dialog", { name: "Editar item do catálogo" });
  await within(dialog).findByRole("heading", { name: `Imagens (${String(count)})` });
  return dialog;
};

const uploads = () =>
  api.writes().filter((call) => call.method === "POST" && call.path === imagesPath);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("catalog item pictures", () => {
  it("shows the first picture as a thumbnail in the list", async () => {
    install(2);
    render(
      <PermissionsProvider permissions={["quote.view", "quote.edit"]}>
        <CatalogSettingsView onAuthenticationRequired={vi.fn()} />
      </PermissionsProvider>,
    );
    const thumb = await screen.findByAltText("Imagem de Hotel Miramar");
    await waitFor(() => expect(thumb).toHaveAttribute("src", "blob:test"));
    expect(
      api.calls.some(
        (call) => call.path === `${imagesPath}/${String(api.images[0]?.["id"])}/content`,
      ),
    ).toBe(true);
  });

  it("uploads a pasted picture with its own type, and leaves a paste with text alone", async () => {
    await openDialog(1);
    expect(fireEvent.paste(document, { clipboardData: clipboardWith([pngFile()], "a\tb") })).toBe(
      true,
    );
    expect(uploads()).toHaveLength(0);
    expect(fireEvent.paste(document, { clipboardData: clipboardWith([pngFile()]) })).toBe(false);
    await waitFor(() => expect(uploads()).toHaveLength(1));
    expect(uploads()[0]?.type).toBe("image/png");
    expect(await screen.findByRole("heading", { name: "Imagens (2)" })).toBeInTheDocument();
    expect(screen.getByText("Imagem colada.")).toBeInTheDocument();
  });

  it("uploads dropped files and the files picked with Adicionar imagens", async () => {
    await openDialog(0);
    fireEvent.drop(document, {
      dataTransfer: { types: ["Files"], files: [pngFile("a.png"), pngFile("b.jpg", "image/jpeg")] },
    });
    await waitFor(() => expect(uploads()).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Escolher imagens"), {
      target: { files: [pngFile("c.webp", "image/webp")] },
    });
    await waitFor(() => expect(uploads()).toHaveLength(3));
    expect(await screen.findByRole("heading", { name: "Imagens (3)" })).toBeInTheDocument();
  });

  it("refuses unsupported files in Portuguese and stops at 12 pictures", async () => {
    await openDialog(12);
    fireEvent.paste(document, { clipboardData: clipboardWith([pngFile()]) });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Limite de 12 imagens por item do catálogo atingido.",
    );
    fireEvent.drop(document, {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["x"], "nota.pdf", { type: "application/pdf" })],
      },
    });
    expect(await screen.findByText(/nota\.pdf: tipo não suportado/u)).toBeInTheDocument();
    expect(uploads()).toHaveLength(0);
  });

  it("deletes only after confirming, with the lock version of the picture", async () => {
    await openDialog(2);
    fireEvent.click(screen.getByLabelText("Mais ações: imagem 1"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Apagar" }));
    const confirm = await screen.findByRole("dialog", { name: "Apagar esta imagem?" });
    expect(api.writes()).toHaveLength(0);
    fireEvent.click(within(confirm).getByRole("button", { name: "Apagar imagem" }));
    await waitFor(() => expect(api.images).toHaveLength(1));
    expect(api.writes()[0]?.path).toContain("?expectedLockVersion=0");
    expect(await screen.findByRole("heading", { name: "Imagens (1)" })).toBeInTheDocument();
  });

  it("edits the caption in the large view and closes the view with Esc without closing the item", async () => {
    await openDialog(2);
    fireEvent.click(screen.getByLabelText("Ver imagem 1 em grande"));
    const view = await screen.findByRole("dialog", { name: "Imagem 1 de 2" });
    // A catalog picture has a caption and credits only: no proposal, cover or line.
    expect(within(view).queryByLabelText("Usar na proposta")).toBeNull();
    const caption = within(view).getByLabelText("Legenda");
    fireEvent.change(caption, { target: { value: "Piscina" } });
    fireEvent.blur(caption);
    await waitFor(() => expect(api.images[0]?.["caption"]).toBe("Piscina"));
    expect(api.writes()[0]?.body).toMatchObject({ caption: "Piscina", expectedLockVersion: "0" });
    fireEvent.keyDown(within(view).getByLabelText("Legenda"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Imagem 1 de 2" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Editar item do catálogo" })).toBeInTheDocument();
  });

  it("reorders by dragging a thumbnail onto another", async () => {
    await openDialog(3);
    const first = screen.getByLabelText("Ver imagem 1 em grande");
    const last = screen.getByLabelText("Ver imagem 3 em grande").closest("li") as HTMLElement;
    const data = { setData: vi.fn(), types: [] as string[] };
    fireEvent.dragStart(first, { dataTransfer: data });
    fireEvent.dragOver(last, { dataTransfer: data });
    fireEvent.drop(last, { dataTransfer: data });
    await waitFor(() => expect(api.images.map((entry) => entry["position"])).toEqual([2, 0, 1]));
  });

  it("asks to save a new item before adding pictures", async () => {
    install(0);
    render(
      <PermissionsProvider permissions={["quote.view", "quote.edit"]}>
        <CatalogSettingsView onAuthenticationRequired={vi.fn()} />
      </PermissionsProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Novo item" }));
    expect(
      await screen.findByText("Guarde o item para poder adicionar imagens."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Escolher imagens")).toBeNull();
  });

  it("imports Pixabay photos by id into the item, with the Pixabay credit", async () => {
    const dialog = await openDialog(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Procurar fotos livres" }));
    const photos = await screen.findByRole("dialog", { name: "Procurar fotos livres" });
    expect(within(photos).getByRole("searchbox")).toHaveValue("Hotel Miramar");
    fireEvent.submit(within(photos).getByRole("searchbox").closest("form") as HTMLFormElement);
    const boxes = await within(photos).findAllByRole("checkbox");
    fireEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(boxes[1] as HTMLElement);
    fireEvent.click(within(photos).getByRole("button", { name: "Importar 2 fotos" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Procurar fotos livres" })).toBeNull(),
    );
    expect(
      api
        .writes()
        .filter((call) => call.path === `${imagesPath}/from-pixabay`)
        .map((call) => call.body),
    ).toEqual([{ pixabayId: 1001 }, { pixabayId: 1002 }]);
    expect(await screen.findByRole("heading", { name: "Imagens (2)" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Ver imagem 1 em grande"));
    expect(await screen.findByRole("dialog", { name: "Imagem 1 de 2" })).toHaveTextContent(
      "Foto: Fotógrafo 1 · Pixabay",
    );
  });

  it("imports a Wikimedia photo into the item from the second tab", async () => {
    const dialog = await openDialog(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Procurar fotos livres" }));
    const photos = await screen.findByRole("dialog", { name: "Procurar fotos livres" });
    fireEvent.click(within(photos).getByRole("tab", { name: "Wikimedia" }));
    fireEvent.submit(within(photos).getByRole("searchbox").closest("form") as HTMLFormElement);
    fireEvent.click((await within(photos).findAllByRole("checkbox"))[0] as HTMLElement);
    fireEvent.click(within(photos).getByRole("button", { name: "Importar 1 foto" }));
    await waitFor(() =>
      expect(api.writes().map((call) => call.path)).toContain(`${imagesPath}/from-commons`),
    );
    expect(await screen.findByRole("heading", { name: "Imagens (1)" })).toBeInTheDocument();
  });
});
