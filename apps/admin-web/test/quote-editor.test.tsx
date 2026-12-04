// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { QuoteCreateDialog } from "../src/quote-create-dialog.js";
import { QuoteEditor } from "../src/quote-editor.js";
import { ToastProvider } from "@travelos/design-system";

import type { QuoteDetail } from "../src/quote-format.js";
import { QuoteSendDialog, SEND_DENIED_MESSAGE } from "../src/quote-send-dialog.js";
import { MockQuoteApi, QUOTE_ID, sampleLines } from "./quote-fixtures.js";

let api: MockQuoteApi;
let override: ((method: string, url: string) => [number, unknown] | null) | null = null;

const install = (instance: MockQuoteApi): void => {
  api = instance;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const url = String(input);
      const forced = override?.(method, url) ?? null;
      const answer =
        forced ??
        api.handle(method, url, typeof init?.body === "string" ? JSON.parse(init.body) : undefined);
      if (answer === null) return new Response("{}", { status: 404 });
      return new Response(JSON.stringify(answer[1]), {
        status: answer[0],
        headers: { "content-type": "application/json" },
      });
    }),
  );
};

const open = async (instance = new MockQuoteApi()): Promise<void> => {
  install(instance);
  render(<QuoteEditor quoteId={QUOTE_ID} onAuthenticationRequired={vi.fn()} />);
  await screen.findByRole("heading", { name: "Orçamento ORC-2027-0007" });
};

const writes = () => api.writes();

beforeEach(() => {
  override = null;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The grid cell with this accessible name (a cell is a td until it is being edited). */
const cell = (name: string): HTMLElement => screen.getByRole("gridcell", { name });

/** Click a cell, type into its input and press the key that commits. */
const edit = (name: string, text: string, key = "Enter"): void => {
  fireEvent.click(cell(name));
  const input = screen.getByRole(/^(Serviço|Fornecedor)/u.test(name) ? "combobox" : "textbox", {
    name,
  });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key });
};

const handleOf = (service: string): HTMLElement => cell(`Mover linha ${service}`);

describe("quote editor sheet (one grid)", () => {
  it("shows included and optional lines in ONE grid, with a Tipo column and both subtotals", async () => {
    await open();
    expect(screen.getAllByRole("grid")).toHaveLength(1);
    expect(screen.getByRole("columnheader", { name: "Tipo" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Opções/u })).toBeNull();
    const grid = screen.getByRole("grid", { name: "Linhas do orçamento" });
    const types = within(grid)
      .getAllByRole("row")
      .map((row) => row.getAttribute("data-type"));
    expect(types.filter((type) => type === "option")).toHaveLength(3); // 2 optional lines + the optional subtotal row
    expect(within(grid).getByRole("rowheader", { name: "Total incluído" })).toBeInTheDocument();
    expect(
      within(grid).getByRole("rowheader", { name: "Total opcional (à parte)" }),
    ).toBeInTheDocument();
    const summary = screen.getByRole("complementary", { name: "Resumo de preço" });
    expect(within(summary).getAllByText(/1\s804,00\s€/u).length).toBeGreaterThan(0);
    // Row height is compact and the grid is described for assistive technology.
    expect(grid).toHaveAttribute("aria-rowcount", "11");
    expect(cell("Serviço: Seguro de viagem")).toHaveAttribute("aria-colindex", "3");
  });

  it("saves one full line PATCH when a cell is edited and Enter is pressed", async () => {
    await open();
    edit("Fornecedor: Passeio de levada", "Levadas Exemplo");
    await waitFor(() => expect(writes()).toHaveLength(1));
    const [call] = writes();
    expect(call?.method).toBe("PATCH");
    expect(call?.path).toContain("/lines/");
    expect(call?.body).toMatchObject({
      supplier: "Levadas Exemplo",
      service: "Passeio de levada",
      expectedLockVersion: "1",
      pvpMinor: "6500",
    });
    expect(
      await screen.findByRole("gridcell", { name: "Fornecedor: Passeio de levada" }),
    ).toHaveTextContent("Levadas Exemplo");
  });

  it("types a pt-PT decimal comma and sends minor-unit strings, never floats", async () => {
    await open();
    edit("PVP: Seguro de viagem", "41,5");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ pvpMinor: "4150" });
  });

  it("creates a line by typing in the always-present empty row, inferring the category", async () => {
    await open();
    edit("Serviço da nova linha", "Hotel Pestana Churchill Bay, 3 noites");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.method).toBe("POST");
    expect(writes()[0]?.body).toEqual({
      section: "BASE",
      category: "ACCOMMODATION",
      service: "Hotel Pestana Churchill Bay, 3 noites",
    });
    // The empty row is still there for the next line.
    expect(
      await screen.findByRole("gridcell", { name: "Serviço da nova linha" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("gridcell", { name: "Serviço: Hotel Pestana Churchill Bay, 3 noites" }),
    ).toBeInTheDocument();
  });

  it("infers a flight from airport codes and puts the new line in Opcional when Tipo says so", async () => {
    await open();
    fireEvent.keyDown(cell("Tipo da nova linha (incluído; O alterna)"), { key: "o" });
    edit("Serviço da nova linha", "LIS-FNC TAP");
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toEqual({
      section: "OPTION",
      category: "FLIGHT",
      service: "LIS-FNC TAP",
    });
  });

  it("Tab after the service creates the line and moves focus to its NET cell", async () => {
    await open();
    edit("Serviço da nova linha", "Visita à adega", "Tab");
    await waitFor(() => expect(writes()).toHaveLength(1));
    await waitFor(() => expect(cell("NET fornecedor: Visita à adega")).toHaveFocus());
    expect(writes()[0]?.body).toMatchObject({ category: "ACTIVITY" });
  });

  it("pasting several tab-separated lines creates several lines", async () => {
    await open();
    const newRow = cell("Serviço da nova linha").closest("tr") as HTMLElement;
    fireEvent.paste(newRow, {
      clipboardData: {
        getData: () =>
          "Hotel Vila Baleira\tMadeira Hotels\t400\t450\t520\t10/5\t14/5\nTransfer privado\tTransfers Exemplo\t30,5\t\t45",
      },
    });
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[0]?.body).toMatchObject({
      section: "BASE",
      category: "ACCOMMODATION",
      service: "Hotel Vila Baleira",
      supplier: "Madeira Hotels",
      netSupplierMinor: "40000",
      recommendedMinor: "45000",
      pvpMinor: "52000",
      startDate: "2027-05-10",
      endDate: "2027-05-14",
    });
    expect(writes()[1]?.body).toMatchObject({
      category: "TRANSFER",
      netSupplierMinor: "3050",
      pvpMinor: "4500",
    });
    expect(screen.getByText(/colunas separadas por Tab/u)).toBeInTheDocument();
  });

  it("caps a paste at 100 lines and says how many were ignored", async () => {
    await open();
    const newRow = cell("Serviço da nova linha").closest("tr") as HTMLElement;
    const text = Array.from({ length: 103 }, (_, i) => `Transfer ${i + 1}\tForn`).join("\n");
    fireEvent.paste(newRow, { clipboardData: { getData: () => text } });
    expect(
      await screen.findByText("Foram coladas as primeiras 100 linhas; 3 ignoradas."),
    ).toBeInTheDocument();
    await waitFor(() => expect(writes()).toHaveLength(100), { timeout: 15000 });
    expect(writes().some((c) => JSON.stringify(c.body).includes("Transfer 101"))).toBe(false);
  }, 30000);

  it("ignores a second Enter or paste while a creation is pending", async () => {
    await open();
    fireEvent.click(cell("Serviço da nova linha"));
    const field = screen.getByRole("combobox", { name: "Serviço da nova linha" });
    fireEvent.change(field, { target: { value: "Seguro extra" } });
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.keyDown(field, { key: "Enter" });
    const newRow = cell("Serviço da nova linha").closest("tr") as HTMLElement;
    fireEvent.paste(newRow, { clipboardData: { getData: () => "Transfer A\tF\nTransfer B\tF" } });
    fireEvent.paste(newRow, { clipboardData: { getData: () => "Transfer A\tF\nTransfer B\tF" } });
    await waitFor(() => expect(screen.queryByText("A criar…")).toBeNull());
    expect(writes()).toHaveLength(1);
    // After it finished, a new paste works again (two lines).
    fireEvent.paste(newRow, { clipboardData: { getData: () => "Transfer A\tF\nTransfer B\tF" } });
    await waitFor(() => expect(writes()).toHaveLength(3));
  });

  it("rejects quantity 0 and 1001 with a message and saves a valid one", async () => {
    await open();
    for (const bad of ["0", "1001"]) {
      fireEvent.click(cell("Quantidade: Seguro de viagem"));
      const field = screen.getByRole("textbox", { name: "Quantidade: Seguro de viagem" });
      fireEvent.change(field, { target: { value: bad } });
      fireEvent.keyDown(field, { key: "Enter" });
      expect(screen.getByRole("alert")).toHaveTextContent("entre 1 e 1000");
      fireEvent.keyDown(field, { key: "Escape" });
    }
    expect(writes()).toHaveLength(0);
    edit("Quantidade: Seguro de viagem", "3");
    await waitFor(() => expect(writes()).toHaveLength(1));
  });

  it("the category select commits when it is left, not on every arrow key", async () => {
    await open();
    fireEvent.click(cell("Categoria: Seguro de viagem"));
    const select = screen.getByRole("combobox", { name: "Categoria: Seguro de viagem" });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "CAR" } });
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.change(select, { target: { value: "OTHER" } });
    expect(writes()).toHaveLength(0);
    fireEvent.keyDown(select, { key: "Enter" });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ category: "OTHER" });
  });

  it("toggles Tipo with the O key or a click, moving the line between included and optional", async () => {
    await open();
    fireEvent.keyDown(cell("Tipo: Seguro de viagem (incluído; O alterna)"), { key: "o" });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/line-order`);
    const order = (writes()[0]?.body as { order: { lineId: string; section: string }[] }).order;
    expect(
      order.find((entry) => entry.lineId === "019b0301-0000-7000-8000-000000000106")?.section,
    ).toBe("OPTION");
    // The optional line comes back as optional and a click puts it back.
    fireEvent.click(
      await screen.findByRole("gridcell", { name: "Tipo: Seguro de viagem (opcional; O alterna)" }),
    );
    await waitFor(() => expect(writes()).toHaveLength(2));
    const back = (writes()[1]?.body as { order: { lineId: string; section: string }[] }).order;
    expect(
      back.find((entry) => entry.lineId === "019b0301-0000-7000-8000-000000000106")?.section,
    ).toBe("BASE");
  });

  it("N focuses the empty row and D duplicates, from the row handle", async () => {
    await open();
    const handle = handleOf("Seguro de viagem");
    handle.focus();
    fireEvent.keyDown(handle, { key: "n" });
    expect(cell("Serviço da nova linha")).toHaveFocus();
    handle.focus();
    fireEvent.keyDown(handle, { key: "d" });
    await waitFor(() => expect(writes().some((c) => c.path.endsWith("/duplicate"))).toBe(true));
  });

  it("Alt+ArrowUp reorders through line-order and announces the move", async () => {
    await open();
    fireEvent.keyDown(handleOf("Voo Funchal – Lisboa"), { key: "ArrowUp", altKey: true });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.method).toBe("PUT");
    expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/line-order`);
    const order = (writes()[0]?.body as { order: { lineId: string }[] }).order;
    expect(order[0]?.lineId).toBe("019b0301-0000-7000-8000-000000000102");
    expect(
      await screen.findByText(/movida para a posição 1 de 7 \(Incluído\)/u),
    ).toBeInTheDocument();
  });

  it("dragging a line onto an optional row changes its Tipo", async () => {
    await open();
    const dataTransfer = { setData: vi.fn(), effectAllowed: "", setDragImage: vi.fn() };
    const grip = handleOf("Seguro de viagem").querySelector(".q-grip") as HTMLElement;
    fireEvent.dragStart(grip, { dataTransfer });
    const target = cell("Serviço: Jantar com espetáculo").closest("tr") as HTMLElement;
    fireEvent.dragOver(target, { dataTransfer, clientY: 0 });
    fireEvent.drop(target.closest("table") as HTMLElement, { dataTransfer });
    await waitFor(() => expect(writes()).toHaveLength(1));
    const order = (writes()[0]?.body as { order: { lineId: string; section: string }[] }).order;
    const moved = order.find((entry) => entry.lineId === "019b0301-0000-7000-8000-000000000106");
    expect(moved?.section).toBe("OPTION");
    expect(order.findIndex((entry) => entry.lineId === moved?.lineId)).toBe(6);
  });

  it("asks before deleting and sends the line lock version", async () => {
    await open();
    const handle = handleOf("Seguro de viagem");
    fireEvent.keyDown(handle, { key: "Delete" });
    const dialog = await screen.findByRole("dialog", { name: "Apagar linha?" });
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apagar linha" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.method).toBe("DELETE");
    expect(writes()[0]?.path).toContain("expectedLockVersion=1");
  });

  it("clicking a line warning focuses that line's service cell", async () => {
    await open();
    fireEvent.click(
      screen.getByRole("button", { name: "Falta indicar o fornecedor desta linha." }),
    );
    await waitFor(() => expect(cell("Serviço: Passeio de levada")).toHaveFocus());
  });

  it("opens flight details under the row with Space and saves each field by itself", async () => {
    await open();
    expect(screen.queryByRole("button", { name: "Guardar detalhes" })).toBeNull();
    const handle = handleOf("Voo Lisboa – Funchal");
    handle.focus();
    fireEvent.keyDown(handle, { key: " " });
    const field = await screen.findByRole("textbox", { name: "Bagagem: Voo Lisboa – Funchal" });
    expect(field).toHaveValue("1 mala de porão");
    fireEvent.change(field, { target: { value: "2 malas" } });
    fireEvent.blur(field);
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ baggage: "2 malas", fromIata: "LIS" });
    // Invalid airport codes are explained and not sent.
    const from = screen.getByRole("textbox", { name: "De (IATA): Voo Lisboa – Funchal" });
    fireEvent.change(from, { target: { value: "lisboa" } });
    fireEvent.blur(from);
    expect(
      await screen.findByText("Use 3 letras maiúsculas, por exemplo LIS."),
    ).toBeInTheDocument();
    expect(writes()).toHaveLength(1);
    // Space closes them again.
    fireEvent.keyDown(handleOf("Voo Lisboa – Funchal"), { key: " " });
    expect(screen.queryByRole("textbox", { name: /Bagagem/u })).toBeNull();
  });

  it("suggests the PVP from NET and the target margin, accepts it with Tab, and never touches a typed PVP", async () => {
    await open();
    // Seguro de viagem has a PVP of 39,00: nothing to suggest, nothing overwritten.
    expect(cell("PVP: Seguro de viagem")).toHaveTextContent("39,00");
    // A line with a NET but no PVP shows the suggestion greyed in the PVP cell.
    edit("Serviço da nova linha", "Visita à adega", "Tab");
    await waitFor(() => expect(cell("NET fornecedor: Visita à adega")).toHaveFocus(), {
      timeout: 5000,
    });
    edit("NET fornecedor: Visita à adega", "100", "Tab");
    await waitFor(() => expect(writes()).toHaveLength(2), { timeout: 5000 });
    const pvp = cell("PVP: Visita à adega");
    // agency net 100 / (1 - 15 %) = 117,65 -> 118 EUR
    await waitFor(() => expect(pvp.querySelector(".g-ghost")).toHaveTextContent(/118,00/u), {
      timeout: 5000,
    });
    pvp.focus();
    fireEvent.keyDown(pvp, { key: "Tab" });
    await waitFor(() => expect(writes()).toHaveLength(3), { timeout: 5000 });
    expect(writes()[2]?.body).toMatchObject({ pvpMinor: "11800", netSupplierMinor: "10000" });
    // A typed PVP is never replaced: changing NET afterwards leaves it as it is.
    edit("NET fornecedor: Visita à adega", "200");
    await waitFor(() => expect(writes()).toHaveLength(4), { timeout: 5000 });
    expect(writes()[3]?.body).toMatchObject({ pvpMinor: "11800", netSupplierMinor: "20000" });
    expect(cell("PVP: Visita à adega").querySelector(".g-ghost")).toBeNull();
  }, 30_000);

  it("shows the margin of each line", async () => {
    await open();
    // PVP 70,00, agency net 520 + 20 % of 80 = 536 -> not hidden in a tooltip
    expect(cell("Margem: Seguro de viagem")).toHaveTextContent(/%/u);
  });

  it("hides and shows secondary columns and remembers the choice", async () => {
    await open();
    expect(screen.getByRole("columnheader", { name: "Fornecedor" })).toBeInTheDocument();
    expect(screen.queryByRole("columnheader", { name: "Descrição" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Fornecedor" }));
    fireEvent.click(screen.getByRole("button", { name: "Descrição" }));
    expect(screen.queryByRole("columnheader", { name: "Fornecedor" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Descrição" })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("travelos.quote-sheet.columns") ?? "{}")).toEqual(
      {
        supplier: false,
        description: true,
        dates: true,
      },
    );
    cleanup();
    await open();
    expect(screen.queryByRole("columnheader", { name: "Fornecedor" })).toBeNull();
    window.localStorage.removeItem("travelos.quote-sheet.columns");
  });
});

describe("column choice storage", () => {
  it("still works when the browser refuses to store the choice", async () => {
    const getItem = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      await open();
      fireEvent.click(screen.getByRole("button", { name: "Fornecedor" }));
      expect(screen.queryByRole("columnheader", { name: "Fornecedor" })).toBeNull();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });
});

describe("quote editor header strip and dates", () => {
  it("edits the trip start in place, completing the year, and offers to shift the service dates", async () => {
    await open();
    const start = screen.getByRole("textbox", { name: "Partida" });
    expect(start).toHaveValue("01/05/2027");
    fireEvent.change(start, { target: { value: "4/5" } });
    fireEvent.keyDown(start, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", {
      name: "Deslocar também as datas dos serviços (+3 dias)?",
    });
    expect(writes()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Deslocar tudo" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/shift-dates`);
    expect(writes()[0]?.body).toEqual({ expectedLockVersion: "5", days: 3 });
    expect(await screen.findByRole("textbox", { name: "Partida" })).toHaveValue("04/05/2027");
    expect(cell("Início: Voo Lisboa – Funchal")).toHaveTextContent("04/05/27");
  });

  it("can change only the start date when the person declines to shift the services", async () => {
    await open();
    const start = screen.getByRole("textbox", { name: "Partida" });
    fireEvent.change(start, { target: { value: "2027-04-28" } });
    fireEvent.blur(start);
    const dialog = await screen.findByRole("dialog", {
      name: "Deslocar também as datas dos serviços (−3 dias)?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Só mudar a partida" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.method).toBe("PATCH");
    expect(writes()[0]?.body).toMatchObject({ startDate: "2027-04-28" });
  });

  it("Esc on the shift question cancels the date change completely", async () => {
    await open();
    const start = screen.getByRole("textbox", { name: "Partida" });
    fireEvent.change(start, { target: { value: "4/5" } });
    fireEvent.keyDown(start, { key: "Enter" });
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes()).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Partida" })).toHaveValue("01/05/2027");
  });

  it("does not ask when no service has dates", async () => {
    await open(
      new MockQuoteApi({
        lines: sampleLines().map((line) => ({ ...line, startDate: null, endDate: null })),
      }),
    );
    const start = screen.getByRole("textbox", { name: "Partida" });
    fireEvent.change(start, { target: { value: "5/5/27" } });
    fireEvent.keyDown(start, { key: "Enter" });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.method).toBe("PATCH");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("quote editor summary and states", () => {
  it("applies the target margin after confirmation", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Aplicar margem alvo" }));
    const dialog = await screen.findByRole("dialog", { name: "Aplicar margem alvo?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Aplicar margem" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/apply-margin`);
    expect(writes()[0]?.body).toEqual({ lineIds: null, rounding: "EURO" });
  });

  it("shows the budget the customer indicated as a note, and nothing when there is none", async () => {
    await open(new MockQuoteApi({ leadBudget: { minorUnits: "300000", currencyCode: "EUR" } }));
    expect(screen.getByText(/Orçamento indicado pelo cliente:/u)).toHaveTextContent(
      /3\s?000,00\s?€/u,
    );
  });

  it("does not show a budget note when the lead gave none", async () => {
    await open();
    expect(screen.queryByText(/Orçamento indicado pelo cliente/u)).not.toBeInTheDocument();
  });

  it("remembers the rounding on the quote and uses it for the suggestions", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Arredondar PVP"), { target: { value: "TEN_EUROS" } });
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/rounding`);
    expect(writes()[0]?.body).toEqual({ expectedLockVersion: "5", rounding: "TEN_EUROS" });
    expect(screen.getByLabelText("Arredondar PVP")).toHaveValue("TEN_EUROS");
    // A reopened quote comes back with the same choice.
    cleanup();
    const reopened = new MockQuoteApi();
    reopened.quote["roundingUnit"] = "TEN_EUROS";
    await open(reopened);
    expect(screen.getByLabelText("Arredondar PVP")).toHaveValue("TEN_EUROS");
  });

  it("pins the PVP manually as minor units", async () => {
    await open();
    fireEvent.click(screen.getByLabelText("Fixar manualmente"));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]?.body).toMatchObject({ pvpOverrideMinor: "180400" });
  });

  it("shows the conflict message with a reload button on 409", async () => {
    await open();
    override = (method) => (method === "PATCH" ? [409, {}] : null);
    edit("Serviço: Seguro de viagem", "Seguro completo");
    const alert = await screen.findByText(/foi alterado por outra pessoa/u);
    expect(alert).toBeInTheDocument();
    override = null;
    fireEvent.click(screen.getByRole("button", { name: "Recarregar orçamento" }));
    await waitFor(() => expect(screen.queryByText(/foi alterado por outra pessoa/u)).toBeNull());
  });

  it("shows the accepted banner and converts to a trip", async () => {
    const instance = new MockQuoteApi({
      state: "ACCEPTED",
      versions: [
        {
          id: "019b0301-0000-7000-8000-000000000501",
          quoteId: QUOTE_ID,
          versionNumber: 1,
          sentAt: "2026-11-28T09:00:00.000Z",
          pvpFinalMinor: "100000",
          currencyCode: "EUR",
          payloadSha256: "ab".repeat(32),
          acceptance: { acceptedAt: "2026-11-29T10:00:00.000Z", acceptedName: "Marta Quintela" },
          isLatest: true,
          shareLinks: [],
        },
      ],
    });
    await open(instance);
    expect(screen.getByText("Aceite por Marta Quintela em 29/11/2026.")).toBeInTheDocument();
    // Accepted quotes are read-only.
    expect(cell("Serviço: Seguro de viagem")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Converter em viagem" }));
    await waitFor(() =>
      expect(window.location.hash).toBe("#/viagens/019b0301-0000-7000-8000-000000000701"),
    );
  });

  it("offers a new version for a sent quote", async () => {
    await open(new MockQuoteApi({ state: "SENT" }));
    expect(cell("Serviço: Seguro de viagem")).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(screen.getByRole("button", { name: "Editar (nova versão)" }));
    await waitFor(() => expect(writes()[0]?.path).toBe(`/api/admin/quotes/${QUOTE_ID}/revise`));
    await waitFor(() =>
      expect(cell("Serviço: Seguro de viagem")).not.toHaveAttribute("aria-disabled"),
    );
  });

  it("opens the draft preview in a new tab", async () => {
    await open();
    const link = screen.getByRole("link", { name: "Pré-visualizar proposta" });
    expect(link).toHaveAttribute("href", `/api/admin/quotes/${QUOTE_ID}/preview`);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });
});

describe("sending", () => {
  it("creates the version, then copies the link and the (edited) message", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Enviar ao cliente" }));
    const dialog = await screen.findByRole("dialog", { name: "Enviar ao cliente" });
    expect(dialog).toHaveTextContent("12/12/2026");
    fireEvent.click(within(dialog).getByRole("button", { name: "Criar link e mensagem" }));
    const ready = await screen.findByRole("dialog", { name: "Proposta pronta a enviar" });
    expect(writes()[0]?.body).toEqual({ expectedLockVersion: "5", expiresAt: null });

    fireEvent.click(within(ready).getByRole("button", { name: "Copiar link" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(`https://propostas.example.test/v/${"A".repeat(43)}`),
    );

    const message = within(ready).getByLabelText("Mensagem");
    expect((message as HTMLTextAreaElement).value).toContain("Olá Marta, segue a vossa proposta");
    fireEvent.change(message, { target: { value: "Olá Marta, aqui está." } });
    fireEvent.click(within(ready).getByRole("button", { name: "Copiar mensagem" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("Olá Marta, aqui está."));
    expect(within(ready).getByRole("link", { name: "Abrir email" })).toHaveAttribute(
      "href",
      expect.stringContaining("body=Ol%C3%A1%20Marta%2C%20aqui%20est%C3%A1."),
    );
    expect(within(ready).getByRole("link", { name: "Abrir WhatsApp" })).toHaveAttribute(
      "href",
      expect.stringContaining("https://wa.me/351912345678?text=Ol%C3%A1%20Marta%2C"),
    );
    // The sent quote is reloaded and becomes read-only.
    await waitFor(() =>
      expect(cell("Serviço: Seguro de viagem")).toHaveAttribute("aria-disabled", "true"),
    );
  });

  it("explains the missing send permission on 403", async () => {
    await open();
    override = (method, url) => (method === "POST" && url.endsWith("/send") ? [403, {}] : null);
    fireEvent.click(screen.getByRole("button", { name: "Enviar ao cliente" }));
    const dialog = await screen.findByRole("dialog", { name: "Enviar ao cliente" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Criar link e mensagem" }));
    expect(await screen.findByText(SEND_DENIED_MESSAGE)).toBeInTheDocument();
  });
});

describe("send without trip dates", () => {
  it("asks for the trip dates when the server answers DATES_REQUIRED", async () => {
    const detail = {
      quote: { id: "019b0301-0000-7000-8000-000000000001", lockVersion: "1", validUntil: null },
    } as unknown as QuoteDetail;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "DATES_REQUIRED" }), {
            status: 422,
            headers: { "content-type": "application/json" },
          }),
      ),
    );
    render(
      <ToastProvider>
        <QuoteSendDialog
          detail={detail}
          onSent={vi.fn()}
          onClose={vi.fn()}
          onAuthenticationRequired={vi.fn()}
        />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Criar link e mensagem" }));
    expect(
      await screen.findByText("Indique as datas da viagem antes de enviar a proposta."),
    ).toBeInTheDocument();
  });
});

describe("new quote dialog", () => {
  it("creates a quote for the pre-selected lead and opens the editor", async () => {
    install(new MockQuoteApi());
    const onClose = vi.fn();
    render(
      <QuoteCreateDialog
        presetLeadId="019b0301-0000-7000-8000-000000000003"
        onClose={onClose}
        onAuthenticationRequired={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Criar orçamento" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/orcamentos/${QUOTE_ID}`));
    expect(writes()[0]?.body).toEqual({ leadId: "019b0301-0000-7000-8000-000000000003" });
  });

  it("makes the person choose a lead when none is given", async () => {
    install(new MockQuoteApi());
    override = (_method, url) =>
      url.startsWith("/api/admin/leads") ? [200, { items: [], nextCursor: null }] : null;
    render(<QuoteCreateDialog onClose={vi.fn()} onAuthenticationRequired={vi.fn()} />);
    expect(await screen.findByText(/Não há pedidos qualificados/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Criar orçamento" }));
    expect(await screen.findByText("Escolha um pedido para continuar.")).toBeInTheDocument();
    expect(writes()).toHaveLength(0);
  });
});

describe("quotes of a lead", () => {
  it("lists them and blocks creation until the lead is qualified", async () => {
    install(new MockQuoteApi());
    const { EntityQuotes } = await import("../src/entity-quotes.js");
    render(
      <EntityQuotes
        leadId="019b0301-0000-7000-8000-000000000003"
        canCreate={false}
        blockedReason="Qualifique o pedido para criar orçamentos."
        onAuthenticationRequired={vi.fn()}
      />,
    );
    expect(await screen.findByRole("link", { name: "ORC-2027-0007" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Novo orçamento" })).toBeDisabled();
    expect(screen.getByText("Qualifique o pedido para criar orçamentos.")).toBeInTheDocument();
  });
});
