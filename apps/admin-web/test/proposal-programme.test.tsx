// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openEditor } from "./gallery-fixtures.js";
import { MockQuoteApi, QUOTE_ID } from "./quote-fixtures.js";

const quotePath = `/api/admin/quotes/${QUOTE_ID}`;
const open = async (api = new MockQuoteApi(), section?: string): Promise<MockQuoteApi> => {
  await openEditor(api, "Proposta ao cliente");
  if (section !== undefined) fireEvent.click(await screen.findByRole("button", { name: section }));
  return api;
};
const dayWrites = (api: MockQuoteApi) => api.writes().filter((call) => call.path.includes("/days"));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("programme: every day editable at once", () => {
  it("shows a title and text field for each day and saves an edit by itself", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    expect(await screen.findByLabelText("Título do dia 1")).toBeInTheDocument();
    expect(screen.getByLabelText("Título do dia 8")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Título do dia 2"), {
      target: { value: "Passeio na costa" },
    });
    fireEvent.change(screen.getByLabelText("Descrição do dia 3"), {
      target: { value: "Manhã livre." },
    });
    expect(dayWrites(api)).toHaveLength(0);
    await waitFor(() => expect(dayWrites(api)).toHaveLength(2), { timeout: 3000 });
    expect(dayWrites(api)[0]).toMatchObject({
      method: "PUT",
      path: `${quotePath}/days/1`,
      body: { title: "Passeio na costa" },
    });
    expect(dayWrites(api)[1]).toMatchObject({
      path: `${quotePath}/days/2`,
      body: { description: "Manhã livre." },
    });
  });

  it("saves at once when focus leaves the field and never saves an empty title", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    const title = await screen.findByLabelText("Título do dia 1");
    fireEvent.change(title, { target: { value: "  " } });
    fireEvent.blur(title);
    expect(screen.getByText("Indique um título.")).toBeInTheDocument();
    expect(dayWrites(api)).toHaveLength(0);
    fireEvent.change(title, { target: { value: "Boas-vindas" } });
    fireEvent.blur(title);
    await waitFor(() => expect(dayWrites(api)).toHaveLength(1));
  });

  it("moves a service to another day with the menu", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    const day1 = await screen.findByRole("list", { name: "Serviços do dia 1" });
    fireEvent.click(within(day1).getByLabelText("Mover Voo Lisboa – Funchal para outro dia"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /dia 3 /u }));
    await waitFor(() =>
      expect(api.writes().find((call) => call.path.includes("/lines/"))?.body).toMatchObject({
        startDate: "2027-05-03",
        endDate: "2027-05-03",
      }),
    );
  });

  it("moves a service by dragging it onto another day", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    const chip = within(await screen.findByRole("list", { name: "Serviços do dia 1" }))
      .getByText("Voo Lisboa – Funchal")
      .closest("li") as HTMLElement;
    const data = { setData: vi.fn(), types: [] as string[] };
    fireEvent.dragStart(chip, { dataTransfer: data });
    const target = await screen.findByLabelText("Dia 4");
    fireEvent.dragOver(target, { dataTransfer: data });
    fireEvent.drop(target, { dataTransfer: data });
    await waitFor(() =>
      expect(api.writes().find((call) => call.path.includes("/lines/"))?.body).toMatchObject({
        startDate: "2027-05-04",
      }),
    );
  });

  it("resets a single day with one DELETE and leaves the other edited days alone", async () => {
    const instance = new MockQuoteApi();
    instance.dayOverrides.set(0, { title: "Meu dia 1", description: null });
    instance.dayOverrides.set(2, { title: "Meu dia 3", description: "Texto" });
    const api = await open(instance, "Programa");
    fireEvent.click(await screen.findByLabelText("Repor sugestão do dia 1"));
    await waitFor(() => expect(dayWrites(api)).toHaveLength(1));
    expect(dayWrites(api)[0]).toMatchObject({ method: "DELETE" });
    expect(dayWrites(api)[0]?.path).toContain(`${quotePath}/days/0?expectedLockVersion=`);
    expect(await screen.findByLabelText("Título do dia 1")).toHaveValue("Chegada a Funchal");
    expect(screen.getByLabelText("Título do dia 3")).toHaveValue("Meu dia 3");
  });

  it("saves a pending day edit when the editor is left", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    fireEvent.change(await screen.findByLabelText("Título do dia 2"), {
      target: { value: "Rápido" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Condições" }));
    await waitFor(() => expect(dayWrites(api)).toHaveLength(1));
    expect(dayWrites(api)[0]?.body).toMatchObject({ title: "Rápido" });
  });

  it("resets every day after confirming", async () => {
    const api = await open(new MockQuoteApi(), "Programa");
    fireEvent.click(await screen.findByRole("button", { name: "Repor sugestões" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Repor sugestões" }));
    await waitFor(() => expect(dayWrites(api)).toHaveLength(1));
    expect(dayWrites(api)[0]?.method).toBe("DELETE");
  });
});

describe("proposal cover and PDF", () => {
  it("saves the proposal title, and clears it when emptied", async () => {
    const api = await open();
    const field = await screen.findByLabelText("Título na proposta");
    expect(field).toHaveAttribute("placeholder", api.quote["title"] as string);
    fireEvent.change(field, { target: { value: "Madeira em família" } });
    fireEvent.blur(field);
    await waitFor(() => expect(api.writes()).toHaveLength(1));
    expect(api.writes()[0]?.body).toMatchObject({ proposalTitle: "Madeira em família" });
    fireEvent.change(await screen.findByLabelText("Título na proposta"), { target: { value: "" } });
    fireEvent.blur(screen.getByLabelText("Título na proposta"));
    await waitFor(() => expect(api.writes()).toHaveLength(2));
    expect(api.writes()[1]?.body).toMatchObject({ proposalTitle: null });
  });

  it("picks the cover and a line picture from the gallery, only among proposal pictures", async () => {
    const instance = new MockQuoteApi();
    instance.addImage({ purpose: "PROPOSAL", caption: "Vista do hotel" });
    instance.addImage({ purpose: "REFERENCE", caption: "Print interno" });
    const api = await open(instance);
    const cover = await screen.findByLabelText("Imagem de capa (da galeria)");
    expect(within(cover).queryByText("Print interno")).toBeNull();
    fireEvent.change(cover, { target: { value: instance.images[0]?.["id"] } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Usar imagem escolhida: Imagem de capa" }),
    );
    await waitFor(() => expect(api.images[0]?.["isCover"]).toBe(true));
    expect(await screen.findByRole("list", { name: "Imagem de capa" })).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: "Imagens" }));
    const lineSelect = (
      await screen.findAllByLabelText(/Imagens da galeria: .* \(da galeria\)/u)
    )[0];
    fireEvent.change(lineSelect as HTMLElement, { target: { value: instance.images[0]?.["id"] } });
    fireEvent.click(
      screen.getAllByRole("button", {
        name: /Usar imagem escolhida: Imagens da galeria/u,
      })[0] as HTMLElement,
    );
    await waitFor(() => expect(api.images[0]?.["lineId"]).not.toBeNull());
  });

  it("Guardar PDF opens the preview and prints when it has loaded", async () => {
    await open();
    const print = vi.fn();
    let onLoad: () => void = () => undefined;
    const win = {
      focus: vi.fn(),
      print,
      addEventListener: (_event: string, handler: () => void) => {
        onLoad = handler;
      },
    };
    const opener = vi.fn(() => win);
    vi.stubGlobal("open", opener);
    fireEvent.click(await screen.findByRole("button", { name: "Guardar PDF" }));
    expect(opener).toHaveBeenCalledWith(`${quotePath}/preview`, "_blank");
    expect(print).not.toHaveBeenCalled();
    onLoad();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it("explains when the browser blocks the window", async () => {
    await open();
    vi.stubGlobal(
      "open",
      vi.fn(() => null),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Guardar PDF" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("bloqueou a janela");
  });
});
