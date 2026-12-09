// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CatalogSettingsView } from "../src/catalog/catalog-settings-view.js";
import { QuoteEditor } from "../src/quote-editor.js";
import { MockPlacesApi, fetchFor } from "./places-fixtures.js";
import { MockQuoteApi, QUOTE_ID } from "./quote-fixtures.js";

const quotePath = `/api/admin/quotes/${QUOTE_ID}`;
let api: MockPlacesApi;

const install = (): MockPlacesApi => {
  api = new MockPlacesApi(new MockQuoteApi());
  vi.stubGlobal("fetch", vi.fn(fetchFor(api)));
  URL.createObjectURL = vi.fn(() => "blob:test");
  URL.revokeObjectURL = vi.fn();
  return api;
};

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const submitSearch = async (dialog: HTMLElement, text?: string): Promise<void> => {
  const field = within(dialog).getByRole("searchbox");
  if (text !== undefined) fireEvent.change(field, { target: { value: text } });
  fireEvent.submit(field.closest("form") as HTMLFormElement);
};
const searches = (): number => api.count("/api/admin/places/search");
const photoSearches = (): number => api.count("/api/admin/places/photos");
const pixabaySearches = (): number => api.count("/api/admin/places/pixabay?");
const wikimedia = (dialog: HTMLElement): void => {
  fireEvent.click(within(dialog).getByRole("tab", { name: "Wikimedia" }));
};

const openCatalogDialog = async (): Promise<HTMLElement> => {
  install();
  render(<CatalogSettingsView onAuthenticationRequired={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Procurar hotel" }));
  return screen.findByRole("dialog", { name: "Procurar hotel" });
};

describe("Procurar hotel in the catalog", () => {
  it("searches only on submit, needs 3 characters and lists name, stars, address and map link", async () => {
    const dialog = await openCatalogDialog();
    const field = within(dialog).getByRole("searchbox");
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "Hot" } });
    fireEvent.change(field, { target: { value: "Hote" } });
    expect(searches()).toBe(0);

    await submitSearch(dialog, "Ho");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Escreva pelo menos 3 letras",
    );
    expect(searches()).toBe(0);

    await submitSearch(dialog, "Hotel Funchal");
    const group = await within(dialog).findByRole("radiogroup", { name: "Resultados da pesquisa" });
    expect(searches()).toBe(1);
    expect(api.calls.find((call) => call.path.includes("places/search"))?.path).toContain(
      "kind=hotel",
    );
    expect(within(dialog).getByText("© colaboradores do OpenStreetMap")).toBeInTheDocument();
    expect(within(group).getByText("Hotel Exemplo 1")).toBeInTheDocument();
    expect(within(group).getByRole("img", { name: "4 estrelas" })).toHaveTextContent("★★★★");
    expect(within(group).getByText(/Rua das Flores 1/u)).toBeInTheDocument();
    const [map] = within(group).getAllByRole("link", { name: "Ver no mapa" });
    expect(map).toHaveAttribute("href", "https://www.openstreetmap.org/node/1001");
    expect(map).toHaveAttribute("target", "_blank");
    expect(map).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("adds the chosen hotel to the catalog and shows it in the list", async () => {
    const dialog = await openCatalogDialog();
    await submitSearch(dialog, "Hotel Funchal");
    const radios = await within(dialog).findAllByRole("radio");
    fireEvent.click(radios[1] as HTMLElement);
    fireEvent.click(within(dialog).getByRole("button", { name: "Adicionar ao catálogo" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Procurar hotel" })).toBeNull(),
    );
    const post = api.calls.find((call) => call.path === "/api/admin/catalog/from-place");
    expect(post?.body).toMatchObject({
      osmId: "node/1002",
      name: "Hotel Exemplo 2",
      category: "ACCOMMODATION",
      stars: null,
    });
    expect(
      await screen.findByText("«Hotel Exemplo 2» adicionado ao catálogo."),
    ).toBeInTheDocument();
    expect(await screen.findByText("Hotel Exemplo 2")).toBeInTheDocument();
  });

  it("says plainly when the lookup service does not answer, and when nothing is found", async () => {
    const dialog = await openCatalogDialog();
    api.placeStatus = 502;
    await submitSearch(dialog, "Hotel Funchal");
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "O serviço de pesquisa não respondeu. Tente de novo daqui a pouco.",
    );
    expect(within(dialog).getByRole("button", { name: "Adicionar ao catálogo" })).toBeDisabled();

    api.placeStatus = 200;
    api.places = [];
    await submitSearch(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Sem resultados. Experimente outro nome ou a cidade.",
    );
  });

  it("closes with Esc without searching", async () => {
    await openCatalogDialog();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(searches()).toBe(0);
  });
});

const openEditor = async (): Promise<void> => {
  install();
  render(<QuoteEditor quoteId={QUOTE_ID} onAuthenticationRequired={vi.fn()} />);
  await screen.findByRole("heading", { name: "Orçamento ORC-2027-0007" });
};
const hotelMenu = "Menu da linha Hotel Atlântico, Funchal";

describe("Procurar hotel inside a quote", () => {
  it("is offered for accommodation lines only", async () => {
    await openEditor();
    fireEvent.click(await screen.findByRole("button", { name: hotelMenu }));
    expect(await screen.findByRole("menuitem", { name: "Procurar hotel" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Menu da linha Seguro de viagem" }));
    await screen.findByRole("menuitem", { name: "Duplicar" });
    expect(screen.queryByRole("menuitem", { name: "Procurar hotel" })).toBeNull();
  });

  it("fills the line (name, stars and address, supplier untouched) and offers the photos", async () => {
    await openEditor();
    fireEvent.click(await screen.findByRole("button", { name: hotelMenu }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Procurar hotel" }));
    const dialog = await screen.findByRole("dialog", { name: "Procurar hotel" });
    expect(within(dialog).getByRole("searchbox")).toHaveValue("Hotel Atlântico, Funchal");
    await submitSearch(dialog);
    await within(dialog).findByRole("radiogroup");
    fireEvent.click(within(dialog).getByRole("button", { name: "Usar nesta linha" }));

    const offer = await screen.findByRole("dialog", { name: "Linha atualizada" });
    const patch = await waitFor(() => {
      const found = api.quotes.writes().find((call) => call.method === "PATCH");
      expect(found).toBeDefined();
      return found;
    });
    expect(patch?.body).toMatchObject({
      service: "Hotel Exemplo 1",
      description: "4★ · Rua das Flores 1, 9000-000 Funchal",
    });
    expect(patch?.body).not.toHaveProperty("supplier", null);

    fireEvent.click(within(offer).getByRole("button", { name: "Procurar fotos deste hotel" }));
    const photos = await screen.findByRole("dialog", { name: "Procurar fotos livres" });
    expect(within(photos).getByRole("searchbox")).toHaveValue("Hotel Exemplo 1");
    expect(
      await within(photos).findByRole("list", { name: "Fotos encontradas" }),
    ).toBeInTheDocument();
    // The hotel's photos are searched in Pixabay first (the first tab), not in Wikimedia.
    expect(pixabaySearches()).toBe(1);
    expect(photoSearches()).toBe(0);
  });

  it("can also add the found hotel to the catalog from the line", async () => {
    await openEditor();
    fireEvent.click(await screen.findByRole("button", { name: hotelMenu }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Procurar hotel" }));
    const dialog = await screen.findByRole("dialog", { name: "Procurar hotel" });
    await submitSearch(dialog);
    await within(dialog).findByRole("radiogroup");
    fireEvent.click(within(dialog).getByRole("button", { name: "Adicionar ao catálogo" }));
    expect(
      await within(dialog).findByText("«Hotel Exemplo 1» foi adicionado ao catálogo."),
    ).toBeInTheDocument();
    expect(api.calls.some((call) => call.path === "/api/admin/catalog/from-place")).toBe(true);
    expect(api.quotes.writes().some((call) => call.method === "PATCH")).toBe(false);
  });
});

const openPhotoDialog = async (): Promise<HTMLElement> => {
  await openEditor();
  fireEvent.click(await screen.findByRole("button", { name: /Imagens e prints/u }));
  fireEvent.click(await screen.findByRole("button", { name: "Procurar fotos livres" }));
  return screen.findByRole("dialog", { name: "Procurar fotos livres" });
};

describe("Procurar fotos livres in the gallery", () => {
  it("prefills the destination, shows the licence notice and searches only on submit", async () => {
    const dialog = await openPhotoDialog();
    wikimedia(dialog);
    expect(within(dialog).getByRole("searchbox")).toHaveValue("Funchal, Madeira");
    expect(
      within(dialog).getByText(
        "Fotos do Wikimedia Commons com licença livre. O crédito ao autor é incluído na proposta.",
      ),
    ).toBeInTheDocument();
    expect(photoSearches()).toBe(0);
    await submitSearch(dialog);
    const list = await within(dialog).findByRole("list", { name: "Fotos encontradas" });
    const image = within(list).getByAltText("File:Funchal vista 1.jpg");
    expect(image).toHaveAttribute("loading", "lazy");
    // Thumbnails come from this server, never straight from Wikimedia.
    expect(image.getAttribute("src")).toBe(
      "/api/admin/places/photos/thumb?fileTitle=File%3AFunchal+vista+1.jpg",
    );
    expect(within(list).getByText("Autora 1 · CC BY-SA 4.0")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Importar fotos" })).toBeDisabled();
  });

  it("imports the chosen photos as «Na proposta» with a credit line in the large view", async () => {
    const dialog = await openPhotoDialog();
    wikimedia(dialog);
    await submitSearch(dialog);
    const boxes = await within(dialog).findAllByRole("checkbox");
    fireEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(boxes[2] as HTMLElement);
    fireEvent.click(within(dialog).getByRole("button", { name: "Importar 2 fotos" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const posts = api.calls.filter((call) => call.path === `${quotePath}/images/from-commons`);
    expect(posts.map((call) => call.body)).toEqual([
      { fileTitle: "File:Funchal vista 1.jpg" },
      { fileTitle: "File:Funchal vista 3.jpg" },
    ]);
    expect(await screen.findByRole("button", { name: "Imagens e prints (2)" })).toBeInTheDocument();
    expect(await screen.findAllByText("Na proposta")).toHaveLength(2);

    fireEvent.click(await screen.findByLabelText("Ver imagem 1 em grande"));
    const view = await screen.findByRole("dialog", { name: "Imagem 1 de 2" });
    expect(view).toHaveTextContent("Foto: Autora 1 · CC BY-SA 4.0");
    expect(within(view).getByRole("link", { name: "CC BY-SA 4.0" })).toHaveAttribute(
      "rel",
      "noopener noreferrer",
    );
  });

  it("keeps the failed one selected and says why, when only some can be imported", async () => {
    const dialog = await openPhotoDialog();
    wikimedia(dialog);
    await submitSearch(dialog);
    api.refused.add("File:Funchal vista 2.jpg");
    for (const box of await within(dialog).findAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(within(dialog).getByRole("button", { name: "Importar 3 fotos" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Esta foto não pode ser importada",
    );
    expect(within(dialog).getByRole("button", { name: "Importar 1 foto" })).toBeEnabled();
    expect(await screen.findByRole("button", { name: "Imagens e prints (2)" })).toBeInTheDocument();
  });

  it("explains an unavailable service and an empty answer, and closes with Esc", async () => {
    const dialog = await openPhotoDialog();
    wikimedia(dialog);
    api.photoStatus = 502;
    await submitSearch(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "O serviço de pesquisa não respondeu. Tente de novo daqui a pouco.",
    );
    api.photoStatus = 200;
    api.photos = [];
    await submitSearch(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Sem resultados. Experimente outro nome ou a cidade.",
    );
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Procurar fotos livres: Pixabay tab", () => {
  it("opens on Pixabay, prefills the destination and searches only on submit", async () => {
    const dialog = await openPhotoDialog();
    expect(within(dialog).getByRole("tab", { name: "Pixabay" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(within(dialog).getByRole("searchbox")).toHaveValue("Funchal, Madeira");
    expect(
      within(dialog).getByText(
        "Fotos do Pixabay (licença Pixabay Content License). O crédito ao autor é incluído na proposta.",
      ),
    ).toBeInTheDocument();
    expect(pixabaySearches()).toBe(0);
    await submitSearch(dialog);
    const list = await within(dialog).findByRole("list", { name: "Fotos encontradas" });
    expect(pixabaySearches()).toBe(1);
    expect(api.calls.find((call) => call.path.includes("places/pixabay?"))?.path).toContain(
      "q=Funchal%2C+Madeira",
    );
    // Thumbnails come from this server, never straight from Pixabay.
    expect(within(list).getAllByRole("img")[0]?.getAttribute("src")).toBe(
      "/api/admin/places/pixabay/thumb?id=1001",
    );
    expect(within(list).getByText("Foto: Fotógrafo 1 · Pixabay")).toBeInTheDocument();
    expect(photoSearches()).toBe(0);
    expect(within(dialog).getByRole("button", { name: "Importar fotos" })).toBeDisabled();
  });

  it("imports the chosen photos by id as «Na proposta», credited «Foto: autor · Pixabay»", async () => {
    const dialog = await openPhotoDialog();
    await submitSearch(dialog);
    const boxes = await within(dialog).findAllByRole("checkbox");
    fireEvent.click(boxes[0] as HTMLElement);
    fireEvent.click(boxes[2] as HTMLElement);
    fireEvent.click(within(dialog).getByRole("button", { name: "Importar 2 fotos" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const posts = api.calls.filter((call) => call.path === `${quotePath}/images/from-pixabay`);
    expect(posts.map((call) => call.body)).toEqual([{ pixabayId: 1001 }, { pixabayId: 1003 }]);
    expect(await screen.findByRole("button", { name: "Imagens e prints (2)" })).toBeInTheDocument();

    fireEvent.click(await screen.findByLabelText("Ver imagem 1 em grande"));
    const view = await screen.findByRole("dialog", { name: "Imagem 1 de 2" });
    expect(view).toHaveTextContent("Foto: Fotógrafo 1 · Pixabay");
    const link = within(view).getByRole("link", { name: "Pixabay" });
    expect(link).toHaveAttribute("href", "https://pixabay.com/photos/funchal-madeira-1001/");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("says plainly when the key is not configured, and Wikimedia keeps working", async () => {
    const dialog = await openPhotoDialog();
    api.pixabayStatus = 503;
    await submitSearch(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Pesquisa de fotos Pixabay não configurada.",
    );
    wikimedia(dialog);
    await submitSearch(dialog);
    expect(
      await within(dialog).findByRole("list", { name: "Fotos encontradas" }),
    ).toBeInTheDocument();
    expect(photoSearches()).toBe(1);
  });

  it("keeps the failed photo selected and says it is gone; explains an unavailable service", async () => {
    const dialog = await openPhotoDialog();
    api.pixabayStatus = 502;
    await submitSearch(dialog);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "O serviço de pesquisa não respondeu. Tente de novo daqui a pouco.",
    );
    api.pixabayStatus = 200;
    await submitSearch(dialog);
    api.pixabayRefused.add(1002);
    for (const box of await within(dialog).findAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(within(dialog).getByRole("button", { name: "Importar 3 fotos" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Esta foto já não está disponível no Pixabay.",
    );
    expect(within(dialog).getByRole("button", { name: "Importar 1 foto" })).toBeEnabled();
  });

  it("keeps the results of each tab when switching between them", async () => {
    const dialog = await openPhotoDialog();
    await submitSearch(dialog);
    await within(dialog).findByRole("list", { name: "Fotos encontradas" });
    wikimedia(dialog);
    expect(within(dialog).queryByRole("list", { name: "Fotos encontradas" })).toBeNull();
    expect(
      within(dialog).getByText(
        "Fotos do Wikimedia Commons com licença livre. O crédito ao autor é incluído na proposta.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("tab", { name: "Pixabay" }));
    expect(within(dialog).getByRole("list", { name: "Fotos encontradas" })).toBeInTheDocument();
    expect(pixabaySearches()).toBe(1);
  });
});
