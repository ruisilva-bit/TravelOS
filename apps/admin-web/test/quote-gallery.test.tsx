// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clipboardWith, openEditor, pngFile } from "./gallery-fixtures.js";
import { MockQuoteApi, QUOTE_ID } from "./quote-fixtures.js";

const quotePath = `/api/admin/quotes/${QUOTE_ID}`;
const uploads = (api: MockQuoteApi) =>
  api.writes().filter((call) => call.method === "POST" && call.path === `${quotePath}/images`);

const withImages = (count: number, over: Record<string, unknown> = {}): MockQuoteApi => {
  const api = new MockQuoteApi();
  for (let n = 0; n < count; n += 1) api.addImage(over);
  return api;
};

const openGallery = async (api: MockQuoteApi): Promise<void> => {
  await openEditor(api);
  fireEvent.click(await screen.findByRole("button", { name: /Imagens e prints/u }));
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("gallery: adding pictures", () => {
  it("uploads a picture pasted with Ctrl+V and shows it in the gallery", async () => {
    const api = new MockQuoteApi();
    await openEditor(api);
    const accepted = fireEvent.paste(document, { clipboardData: clipboardWith([pngFile()]) });
    expect(accepted).toBe(false);
    await waitFor(() => expect(uploads(api)).toHaveLength(1));
    expect(await screen.findByRole("button", { name: "Imagens e prints (1)" })).toBeInTheDocument();
    expect(await screen.findByText("Print de referência (interno)")).toBeInTheDocument();
  });

  it("leaves a text paste alone, so the grid still creates lines from it", async () => {
    const api = new MockQuoteApi();
    await openEditor(api);
    const prevented = !fireEvent.paste(document, { clipboardData: clipboardWith([], "a\tb") });
    expect(prevented).toBe(false);
    expect(uploads(api)).toHaveLength(0);
    const row = screen.getByLabelText("Serviço da nova linha").closest("tr") as HTMLElement;
    fireEvent.paste(row, {
      clipboardData: {
        getData: () =>
          "Hotel Vila Baleira\tMadeira Hotels\t400\t450\t520\nTransfer privado\tTransfers Exemplo\t30\t\t45",
        items: [{ kind: "string", type: "text/plain" }],
      },
    });
    await waitFor(() =>
      expect(api.writes().filter((call) => call.path === `${quotePath}/lines`)).toHaveLength(2),
    );
  });

  it("uploads dropped files and ignores drags that carry no files", async () => {
    const api = new MockQuoteApi();
    await openEditor(api);
    const none = fireEvent.drop(document, { dataTransfer: { types: ["text/plain"], files: [] } });
    expect(none).toBe(true);
    fireEvent.drop(document, {
      dataTransfer: { types: ["Files"], files: [pngFile("a.png"), pngFile("b.jpg", "image/jpeg")] },
    });
    await waitFor(() => expect(uploads(api)).toHaveLength(2));
    expect(await screen.findByRole("button", { name: "Imagens e prints (2)" })).toBeInTheDocument();
  });

  it("uploads the files picked with Adicionar imagens", async () => {
    const api = new MockQuoteApi();
    await openGallery(api);
    fireEvent.click(screen.getByRole("button", { name: "Adicionar imagens" }));
    fireEvent.change(screen.getByLabelText("Escolher imagens"), {
      target: { files: [pngFile("a.png"), pngFile("b.webp", "image/webp")] },
    });
    await waitFor(() => expect(uploads(api)).toHaveLength(2));
  });

  it("refuses unsupported types and files over 10 MB in Portuguese, without uploading", async () => {
    const api = new MockQuoteApi();
    await openGallery(api);
    const big = pngFile("grande.png");
    Object.defineProperty(big, "size", { value: 10 * 1024 * 1024 + 1 });
    fireEvent.drop(document, {
      dataTransfer: {
        types: ["Files"],
        files: [new File(["x"], "nota.pdf", { type: "application/pdf" }), big],
      },
    });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("nota.pdf: tipo não suportado");
    expect(alert).toHaveTextContent("grande.png: maior que 10 MB");
    expect(uploads(api)).toHaveLength(0);
  });

  it("stops at the 60 picture limit", async () => {
    const api = withImages(60);
    await openGallery(api);
    fireEvent.paste(document, { clipboardData: clipboardWith([pngFile()]) });
    expect(await screen.findByRole("alert")).toHaveTextContent("Limite de 60 imagens");
    expect(uploads(api)).toHaveLength(0);
  });
});

describe("gallery: using pictures", () => {
  it("marks a picture for the proposal, as cover and on a line", async () => {
    const api = withImages(1);
    await openGallery(api);
    fireEvent.click(await screen.findByLabelText("Usar na proposta: imagem 1"));
    await waitFor(() => expect(api.images[0]?.["purpose"]).toBe("PROPOSAL"));
    expect(await screen.findByText("Na proposta")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Capa: imagem 1"));
    await waitFor(() => expect(api.images[0]?.["isCover"]).toBe(true));
    fireEvent.change(screen.getByLabelText("Associar imagem 1 a uma linha"), {
      target: { value: "019b0301-0000-7000-8000-000000000102" },
    });
    await waitFor(() =>
      expect(api.images[0]?.["lineId"]).toBe("019b0301-0000-7000-8000-000000000102"),
    );
    expect(
      api.writes().filter((c) => c.method === "PATCH" && c.path.includes("/images/")),
    ).toHaveLength(3);
  });

  it("saves a caption when focus leaves the field", async () => {
    const api = withImages(1);
    await openGallery(api);
    const field = await screen.findByLabelText("Legenda de imagem 1");
    fireEvent.change(field, { target: { value: "Receção" } });
    fireEvent.blur(field);
    await waitFor(() => expect(api.images[0]?.["caption"]).toBe("Receção"));
  });

  it("says a picture marked after sending stays for the next sent version", async () => {
    const api = withImages(1);
    api.quote["state"] = "SENT";
    await openGallery(api);
    expect(screen.queryByText("Fica na próxima versão enviada.")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByLabelText("Usar na proposta: imagem 1"));
    expect(await screen.findByText("Fica na próxima versão enviada.")).toBeInTheDocument();
  });

  it("deletes only after confirming", async () => {
    const api = withImages(2);
    await openGallery(api);
    fireEvent.click(await screen.findByLabelText("Apagar imagem 1"));
    const dialog = await screen.findByRole("dialog");
    expect(api.writes().some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Apagar imagem" }));
    await waitFor(() => expect(api.images).toHaveLength(1));
    expect(api.writes().find((call) => call.method === "DELETE")?.path).toContain(
      "?expectedLockVersion=1",
    );
    expect(await screen.findByRole("button", { name: "Imagens e prints (1)" })).toBeInTheDocument();
  });

  it("reorders by dragging one picture onto another", async () => {
    const api = withImages(3);
    await openGallery(api);
    const items = (await screen.findAllByLabelText(/^Legenda de imagem/u)).map(
      (field) => field.closest("li") as HTMLElement,
    );
    const first = items[0] as HTMLElement;
    const last = items[2] as HTMLElement;
    const data = { setData: vi.fn(), types: [] as string[] };
    fireEvent.dragStart(first, { dataTransfer: data });
    fireEvent.dragOver(last, { dataTransfer: data });
    fireEvent.drop(last, { dataTransfer: data });
    await waitFor(() => expect(api.images.map((image) => image["position"])).toEqual([2, 0, 1]));
    expect(api.images.map((image) => image["id"]).slice(-1)).toHaveLength(1);
  });
});

describe("gallery: large view", () => {
  it("moves with the arrows, closes with Esc and asks before deleting with Delete", async () => {
    const api = withImages(3);
    await openGallery(api);
    fireEvent.click(await screen.findByLabelText("Ver imagem 1 em grande"));
    expect(screen.getByRole("dialog", { name: "Imagem 1 de 3" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowRight" });
    expect(screen.getByRole("dialog", { name: "Imagem 2 de 3" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "ArrowLeft" });
    expect(screen.getByRole("dialog", { name: "Imagem 1 de 3" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Delete" });
    const confirm = await screen.findByRole("dialog", { name: "Apagar esta imagem?" });
    expect(api.images).toHaveLength(3);
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancelar" }));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: /Imagem 1 de 3/u })).toBeNull(),
    );
  });
});

describe("duplicating a quote", () => {
  it("says how many pictures could not be copied", async () => {
    const api = new MockQuoteApi();
    api.imagesSkipped = 2;
    await openEditor(api);
    fireEvent.click(screen.getByRole("button", { name: "Mais ações do orçamento" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Duplicar orçamento" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Duplicar" }));
    expect(await screen.findByText("2 imagens não foram copiadas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abrir a cópia" })).toBeInTheDocument();
  });
});
