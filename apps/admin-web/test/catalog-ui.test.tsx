// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CatalogSettingsView } from "../src/catalog/catalog-settings-view.js";
import { PermissionsProvider } from "../src/permissions.js";
import { QuoteCreateDialog } from "../src/quote-create-dialog.js";
import { QuoteEditor } from "../src/quote-editor.js";
import { COPY_ID, LEAD_B, MockCatalogApi, TEMPLATE_ID, catalogItem } from "./catalog-fixtures.js";
import { MockQuoteApi, QUOTE_ID } from "./quote-fixtures.js";

let quotes: MockQuoteApi;
let catalog: MockCatalogApi;

const lead = {
  id: LEAD_B,
  agencyId: "019b0301-0000-7000-8000-000000000001",
  source: "WEBSITE",
  contactGivenName: "Rui",
  contactFamilyName: "Pires",
  contactEmail: null,
  contactPhone: null,
  internalNote: null,
  state: "QUALIFIED",
  qualifiedCustomerId: "019b0301-0000-7000-8000-000000000002",
  disqualificationReason: null,
  lockVersion: "1",
  createdAt: "2026-11-01T10:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  closedAt: null,
};

const install = (state = "DRAFT"): void => {
  quotes = new MockQuoteApi({ state });
  catalog = new MockCatalogApi(quotes);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const url = String(input);
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const answer =
        catalog.handle(method, url, body) ??
        (url.startsWith("/api/admin/leads")
          ? ([200, { items: [lead], nextCursor: null }] as [number, unknown])
          : quotes.handle(method, url, body)) ??
        ([404, {}] as [number, unknown]);
      return new Response(JSON.stringify(answer[1]), {
        status: answer[0],
        headers: { "content-type": "application/json" },
      });
    }),
  );
};

const open = async (state = "DRAFT"): Promise<void> => {
  install(state);
  render(<QuoteEditor quoteId={QUOTE_ID} onAuthenticationRequired={vi.fn()} />);
  await screen.findByRole("heading", { name: "Orçamento ORC-2027-0007" });
};

beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const typeInto = (name: string, text: string): HTMLElement => {
  fireEvent.click(screen.getByRole("gridcell", { name }));
  const input = screen.getByRole("combobox", { name });
  fireEvent.change(input, { target: { value: text } });
  return input;
};
const searches = (): number =>
  catalog.calls.filter((c) => c.path.startsWith("/api/admin/catalog?")).length;
const menu = async (name: string, item: string): Promise<void> => {
  fireEvent.click(screen.getByRole("button", { name }));
  fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};

describe("catalog autocomplete in the grid", () => {
  it("opens a listbox after 2 characters (debounced), moves with the arrows and picks with Enter", async () => {
    await open();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const input = typeInto("Serviço da nova linha", "h");
    act(() => vi.advanceTimersByTime(350));
    expect(searches()).toBe(0);
    vi.useRealTimers();
    expect(screen.queryByRole("listbox")).toBeNull();

    fireEvent.change(input, { target: { value: "ho" } });
    fireEvent.change(input, { target: { value: "hot" } });
    const list = await screen.findByRole("listbox", { name: "Serviço da nova linha" });
    expect(searches()).toBe(1); // typing twice quickly is one request
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent("Hotel Miramar");
    expect(options[0]).toHaveTextContent("Hotéis Exemplo");
    expect(options[0]).toHaveTextContent("Alojamento");
    expect(options[0]).toHaveTextContent("520,00");
    expect(input).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", options[0]?.id);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(options[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(catalog.writes()).toHaveLength(1));
    expect(catalog.writes()[0]).toMatchObject({
      path: `/api/admin/quotes/${QUOTE_ID}/lines/from-catalog`,
      body: { catalogItemId: catalog.items[0]?.["id"], sheet: "BASE" },
    });
    await screen.findByRole("gridcell", { name: "Serviço: Hotel Miramar" });
    // The typed text was not also created as a free line.
    expect(quotes.writes().some((w) => w.path.endsWith("/lines"))).toBe(false);
  });

  it("creates the line in the Opcional sheet when the new row is set to Opcional", async () => {
    await open();
    fireEvent.keyDown(screen.getByRole("gridcell", { name: /^Tipo da nova linha/u }), { key: "o" });
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(catalog.writes()[0]?.body).toMatchObject({ sheet: "OPTION" }));
  });

  it("Esc closes the list but keeps the edit; Enter without picking keeps the free text", async () => {
    await open();
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Serviço da nova linha" })).toHaveValue("hotel");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(quotes.writes()[0]).toMatchObject({
        path: `/api/admin/quotes/${QUOTE_ID}/lines`,
        body: { service: "hotel" },
      }),
    );
    expect(catalog.writes()).toHaveLength(0);
  });

  it("picking with the mouse works too", async () => {
    await open();
    typeInto("Serviço da nova linha", "transfer");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel transfer privado/u }));
    await waitFor(() => expect(catalog.writes()).toHaveLength(1));
  });

  it("fills an existing line and asks before replacing typed prices", async () => {
    await open();
    typeInto("Serviço: Passeio de levada", "hotel");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel Miramar/u }));
    const dialog = await screen.findByRole("dialog", { name: "Substituir os preços da linha?" });
    expect(quotes.writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Substituir preços" }));
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    expect(quotes.writes()[0]?.body).toMatchObject({
      service: "Hotel Miramar",
      supplier: "Hotéis Exemplo",
      category: "ACCOMMODATION",
      netSupplierMinor: "40000",
      pvpMinor: "52000",
      roomType: "Duplo",
    });
  });

  it("can keep the typed prices when filling an existing line", async () => {
    await open();
    typeInto("Serviço: Passeio de levada", "hotel");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel Miramar/u }));
    fireEvent.click(await screen.findByRole("button", { name: "Manter os meus preços" }));
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    const body = quotes.writes()[0]?.body as Record<string, unknown>;
    expect(body["service"]).toBe("Hotel Miramar");
    expect(body["pvpMinor"]).toBe("6500");
  });

  it("fills without asking when the catalog item has no prices", async () => {
    await open();
    typeInto("Serviço: Passeio de levada", "transfer");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel transfer privado/u }));
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(quotes.writes()[0]?.body).toMatchObject({
      service: "Hotel transfer privado",
      pvpMinor: "6500",
    });
  });

  it("a double click on a pick creates one line only", async () => {
    await open();
    typeInto("Serviço da nova linha", "hotel");
    const option = await screen.findByRole("option", { name: /Hotel Miramar/u });
    fireEvent.click(option);
    fireEvent.click(option);
    await waitFor(() => expect(catalog.writes()).toHaveLength(1));
    await screen.findByRole("gridcell", { name: "Serviço: Hotel Miramar" });
    expect(catalog.writes().filter((w) => w.path.endsWith("/from-catalog"))).toHaveLength(1);
  });

  it("does not ask when the item's prices equal the line's, and keeps a typed supplier", async () => {
    await open();
    catalog.items.push(
      catalogItem(5, {
        category: "ACTIVITY",
        service: "Levada do Caldeirão Verde",
        supplierName: null,
        details: null,
        netSupplierMinor: "3500",
        recommendedMinor: "4500",
        pvpMinor: "5500",
      }),
    );
    typeInto("Serviço: Transfer aeroporto – hotel", "levada");
    fireEvent.click(await screen.findByRole("option", { name: /Levada do Caldeirão/u }));
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    const body = quotes.writes()[0]?.body as Record<string, unknown>;
    expect(body["service"]).toBe("Levada do Caldeirão Verde");
    expect(body["supplier"]).toBe("Madeira Transfers"); // not wiped by the item's missing supplier
    expect(body["fromIata"]).toBeNull(); // category changed away from a flight
  });

  it("keeps flight details when the item has none", async () => {
    await open();
    catalog.items.push(
      catalogItem(6, {
        category: "FLIGHT",
        service: "Voo genérico",
        supplierName: null,
        details: null,
        netSupplierMinor: null,
        recommendedMinor: null,
        pvpMinor: null,
      }),
    );
    typeInto("Serviço: Voo Lisboa – Funchal", "voo gen");
    fireEvent.click(await screen.findByRole("option", { name: /Voo genérico/u }));
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    const body = quotes.writes()[0]?.body as Record<string, unknown>;
    expect(body["fromIata"]).toBe("LIS");
    expect(body["supplier"]).toBe("TAP");
  });

  it("drops the old suggestions as soon as the text changes and when the edit ends", async () => {
    await open();
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.change(input, { target: { value: "hotel " } });
    expect(screen.queryByRole("listbox")).toBeNull();
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyDown(input, { key: "Escape" }); // second Esc cancels the edit
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(screen.getByRole("gridcell", { name: "Serviço da nova linha" }));
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("suggests suppliers in the Fornecedor cell", async () => {
    await open();
    const input = typeInto("Fornecedor: Passeio de levada", "mad");
    const list = await screen.findByRole("listbox", { name: "Fornecedor: Passeio de levada" });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(quotes.writes()).toHaveLength(1));
    expect(quotes.writes()[0]?.body).toMatchObject({ supplier: "Madeira Transfers" });
  });

  it("saves a line to the catalog from the row menu", async () => {
    await open();
    await menu("Menu da linha Passeio de levada", "Guardar no catálogo");
    expect(await screen.findByText("Guardado no catálogo.")).toBeInTheDocument();
    expect(catalog.writes()[0]?.path).toMatch(/\/lines\/[^/]+\/save-to-catalog$/u);
  });
});

describe("duplicate and templates in the quote menu", () => {
  it("duplicates to the same request and opens the copy", async () => {
    await open();
    await menu("Mais ações do orçamento", "Duplicar orçamento");
    fireEvent.click(screen.getByRole("button", { name: "Duplicar" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/orcamentos/${COPY_ID}`));
    expect(catalog.writes()[0]?.body).toEqual({});
  });

  it("duplicates to another request chosen from a list", async () => {
    await open();
    await menu("Mais ações do orçamento", "Duplicar orçamento");
    fireEvent.click(screen.getByRole("radio", { name: "Outro pedido" }));
    fireEvent.click(screen.getByRole("button", { name: "Duplicar" }));
    expect(await screen.findByText(/Escolha o pedido/u)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /Rui Pires/u }));
    fireEvent.click(screen.getByRole("button", { name: "Duplicar" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/orcamentos/${COPY_ID}`));
    expect(catalog.writes()[0]?.body).toEqual({ leadId: LEAD_B });
  });

  it("saves the quote as a template with a name", async () => {
    await open();
    await menu("Mais ações do orçamento", "Guardar como modelo");
    const name = screen.getByRole("textbox", { name: "Nome do modelo" });
    fireEvent.change(name, { target: { value: "Madeira clássica" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar modelo" }));
    expect(await screen.findByText("Modelo guardado.")).toBeInTheDocument();
    expect(catalog.writes()[0]?.body).toEqual({ name: "Madeira clássica" });
  });

  it("creates a quote from a template, with a preview of the lines", async () => {
    install();
    render(
      <QuoteCreateDialog
        presetLeadId={LEAD_B}
        onClose={vi.fn()}
        onAuthenticationRequired={vi.fn()}
      />,
    );
    const select = await screen.findByRole("combobox", { name: "A partir de um modelo" });
    fireEvent.change(select, { target: { value: TEMPLATE_ID } });
    expect(screen.getByRole("status")).toHaveTextContent("6 linhas, 8 dias");
    fireEvent.click(screen.getByRole("button", { name: "Criar orçamento" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/orcamentos/${COPY_ID}`));
    expect(catalog.writes()[0]).toMatchObject({
      path: "/api/admin/quotes/from-template",
      body: { templateId: TEMPLATE_ID, leadId: LEAD_B },
    });
  });
});

const renderSettings = (permissions?: string[]) => {
  install();
  render(
    <PermissionsProvider permissions={permissions}>
      <CatalogSettingsView onAuthenticationRequired={vi.fn()} />
    </PermissionsProvider>,
  );
};

describe("catalog settings screen", () => {
  it("lists, searches, filters, edits, adds and archives items", async () => {
    renderSettings(["quote.view", "quote.edit"]);
    const table = await screen.findByRole("table", { name: "Catálogo de serviços" });
    await within(table).findByText("Hotel Miramar");
    expect(within(table).getAllByRole("row")).toHaveLength(3);

    fireEvent.change(screen.getByRole("searchbox", { name: "Procurar" }), {
      target: { value: "transfer" },
    });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    fireEvent.change(screen.getByRole("searchbox", { name: "Procurar" }), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Categoria" }), {
      target: { value: "TRANSFER" },
    });
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Categoria" }), {
      target: { value: "" },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Editar Hotel Miramar" }));
    const dialog = await screen.findByRole("dialog", { name: "Editar item do catálogo" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "PVP habitual" }), {
      target: { value: "550,5" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(catalog.writes()).toHaveLength(1));
    expect(catalog.writes()[0]).toMatchObject({
      method: "PUT",
      body: { pvpMinor: "55050", expectedLockVersion: "1", details: { roomType: "Duplo" } },
    });

    fireEvent.click(await screen.findByRole("button", { name: "Novo item" }));
    const add = await screen.findByRole("dialog", { name: "Novo item do catálogo" });
    fireEvent.click(within(add).getByRole("button", { name: "Guardar" }));
    expect(await within(add).findByText("Indique o nome do serviço.")).toBeInTheDocument();
    fireEvent.change(within(add).getByRole("textbox", { name: "Serviço" }), {
      target: { value: "Jantar fado" },
    });
    fireEvent.click(within(add).getByRole("button", { name: "Guardar" }));
    await waitFor(() => expect(catalog.writes()).toHaveLength(2));
    expect(catalog.writes()[1]).toMatchObject({
      method: "POST",
      body: { service: "Jantar fado", category: "OTHER" },
    });

    await screen.findByText("Jantar fado"); // the list was reloaded
    // Retried: a reload of the list may replace the row right under the click.
    await waitFor(
      () => {
        fireEvent.click(screen.getByRole("button", { name: "Arquivar Hotel Miramar" }));
        expect(screen.getByRole("dialog", { name: "Arquivar item?" })).toBeInTheDocument();
      },
      { timeout: 4000 },
    );
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Arquivar item?" })).getByRole("button", {
        name: "Arquivar",
      }),
    );
    await waitFor(() => expect(catalog.writes()[2]?.path).toMatch(/\/archive$/u));
    await waitFor(() => expect(screen.queryByText("Hotel Miramar")).toBeNull());
  });

  it("is read-only without the edit permission", async () => {
    renderSettings(["quote.view"]);
    await screen.findByText("Hotel Miramar");
    expect(screen.queryByRole("button", { name: "Novo item" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Editar / })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Arquivar / })).toBeNull();
    expect(screen.getByText("Só pode consultar o catálogo.")).toBeInTheDocument();
  });

  it("manages templates in the Modelos tab", async () => {
    renderSettings(["quote.view", "quote.edit"]);
    fireEvent.click(await screen.findByRole("tab", { name: "Modelos" }));
    await screen.findByText("Madeira 7 noites");
    fireEvent.click(screen.getByRole("button", { name: "Arquivar modelo Madeira 7 noites" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Arquivar modelo?" })).getByRole("button", {
        name: "Arquivar",
      }),
    );
    await waitFor(() =>
      expect(catalog.writes()[0]?.path).toBe(`/api/admin/quote-templates/${TEMPLATE_ID}/archive`),
    );
    expect(await screen.findByText("Sem modelos")).toBeInTheDocument();
  });
});

describe("pictures of a catalog item reach the proposal", () => {
  it("says how many pictures a catalog line brought to the proposal", async () => {
    await open();
    catalog.items[0]!["imageCount"] = 2;
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      await screen.findByText("2 imagens do catálogo adicionadas à proposta."),
    ).toBeInTheDocument();
  });

  it("also says which pictures did not fit in the quote", async () => {
    await open();
    Object.assign(catalog.items[0]!, { imageCount: 3, imagesSkipped: 1 });
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      await screen.findByText("2 imagens do catálogo adicionadas à proposta."),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(
        "1 imagem do catálogo não foi adicionada: o orçamento já tem o máximo de 60 imagens.",
      ),
    ).toBeInTheDocument();
  });

  it("does not blame the 60 limit when the pictures could not be copied at all", async () => {
    await open();
    Object.assign(catalog.items[0]!, { imageCount: 2, imagesUnavailable: true });
    const input = typeInto("Serviço da nova linha", "hotel");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      await screen.findByText("Não foi possível copiar as imagens do catálogo."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/máximo de 60 imagens/u)).toBeNull();
    // The line itself was made.
    await screen.findByRole("gridcell", { name: "Serviço: Hotel Miramar" });
  });

  it("copies the pictures when the item is picked into an existing line, and says nothing for an item without pictures", async () => {
    await open();
    catalog.items[0]!["imageCount"] = 1;
    typeInto("Serviço: Passeio de levada", "hotel");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel Miramar/u }));
    fireEvent.click(
      within(
        await screen.findByRole("dialog", { name: "Substituir os preços da linha?" }),
      ).getByRole("button", { name: "Substituir preços" }),
    );
    expect(
      await screen.findByText("1 imagem do catálogo adicionada à proposta."),
    ).toBeInTheDocument();
    expect(catalog.writes().at(-1)).toMatchObject({
      path: expect.stringMatching(/\/lines\/[^/]+\/catalog-images$/u),
      body: { catalogItemId: catalog.items[0]?.["id"] },
    });

    const before = catalog.writes().length;
    const patches = quotes.writes().length;
    catalog.items[0]!["imageCount"] = 0;
    typeInto("Serviço: Hotel Miramar", "hotel");
    fireEvent.click(await screen.findByRole("option", { name: /Hotel Miramar/u }));
    await waitFor(() => expect(quotes.writes().length).toBeGreaterThan(patches));
    expect(catalog.writes()).toHaveLength(before);
  });
});
