// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { checkFile, mountTravellerForm, MAX_FILE_BYTES } from "../src/travellers.js";
import { chooseFiles, fail, fakeApi, file, flush, TOKEN, tokens } from "./fakes.js";

const mount = (count = 2, api = fakeApi()) => {
  const container = document.createElement("div");
  document.body.append(container);
  mountTravellerForm(container, count, {
    api,
    tokens: tokens(),
    token: TOKEN,
    today: "2027-02-01",
  });
  return { container, api };
};

const control = (container: HTMLElement, row: number, name: string): HTMLInputElement =>
  container.querySelectorAll(".tf-row")[row]!.querySelector(`[name=${name}]`)!;

const fillRow = (container: HTMLElement, row: number, who: string): void => {
  control(container, row, "name").value = who;
  control(container, row, "birthDate").value = "1985-04-12";
  control(container, row, "nationality").value = "PT";
  control(container, row, "documentType").value = "PASSPORT";
  control(container, row, "documentNumber").value = `P${String(row)}123456`;
  control(container, row, "documentExpiry").value = "2031-09-30";
};

const send = async (container: HTMLElement): Promise<void> => {
  container.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  await flush();
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("traveller form", () => {
  it("draws one labelled block per expected traveller", () => {
    const { container } = mount(3);
    expect(container.querySelectorAll(".tf-row")).toHaveLength(3);
    expect(container.querySelector("legend")?.textContent).toBe("Viajante 1");
    expect(container.textContent).toContain("Nome como no documento");
    expect(container.textContent).toContain("Passaporte");
    expect(container.textContent).toContain("Cartão de identificação");
    expect(control(container, 0, "files").getAttribute("accept")).toContain(".pdf");
  });

  it("does not send until every traveller is complete", async () => {
    const { container, api } = mount(2);
    fillRow(container, 0, "Ana Silva");
    await send(container);
    expect(api.action).not.toHaveBeenCalled();
    expect(container.querySelector(".tf-message")?.textContent).toContain("Viajante 2");
  });

  it("sends the data exactly as the importer expects, then the files", async () => {
    const { container, api } = mount(2);
    fillRow(container, 0, "  Ana Silva ");
    fillRow(container, 1, "Rui Silva");
    control(container, 1, "documentType").value = "ID_CARD";
    chooseFiles(control(container, 0, "files"), [file("passaporte.pdf", 100, "application/pdf")]);
    chooseFiles(control(container, 1, "files"), [file("cc.jpg", 100, "image/jpeg")]);
    await send(container);

    expect(api.action).toHaveBeenCalledWith(
      TOKEN,
      "TRAVELLER_DATA",
      {
        travellers: [
          {
            name: "Ana Silva",
            birthDate: "1985-04-12",
            nationality: "PT",
            documentType: "PASSPORT",
            documentNumber: "P0123456",
            documentExpiry: "2031-09-30",
          },
          {
            name: "Rui Silva",
            birthDate: "1985-04-12",
            nationality: "PT",
            documentType: "ID_CARD",
            documentNumber: "P1123456",
            documentExpiry: "2031-09-30",
          },
        ],
      },
      "turnstile-token",
    );
    expect(api.upload).toHaveBeenCalledTimes(2);
    expect(vi.mocked(api.upload).mock.calls.map((call) => call[1])).toEqual([0, 1]);
    expect(container.querySelector(".tf-message")?.textContent).toContain("Dados enviados");
  });

  it("refuses a file that is too big or the wrong type before any request", async () => {
    const { container, api } = mount(1);
    fillRow(container, 0, "Ana Silva");
    chooseFiles(control(container, 0, "files"), [file("grande.pdf", MAX_FILE_BYTES + 1)]);
    await send(container);
    expect(api.action).not.toHaveBeenCalled();
    expect(container.querySelector(".tf-message")?.textContent).toContain("demasiado grande");

    chooseFiles(control(container, 0, "files"), [file("nota.docx", 10)]);
    await send(container);
    expect(api.action).not.toHaveBeenCalled();
    expect(container.querySelector(".tf-message")?.textContent).toContain(
      "tipo de ficheiro não aceite",
    );
  });

  it("checkFile accepts PDF, JPG and PNG up to 10 MB", () => {
    expect(checkFile(file("a.PDF", 5, "application/pdf"))).toBeNull();
    expect(checkFile(file("a.jpeg", 5, "image/jpeg"))).toBeNull();
    expect(checkFile(file("a.png", MAX_FILE_BYTES, "image/png"))).toBeNull();
    expect(checkFile(file("a.png", MAX_FILE_BYTES + 1))).toContain("demasiado grande");
    expect(checkFile(file("a.gif", 5))).toContain("tipo de ficheiro");
    expect(checkFile(file("a.pdf", 0))).toContain("vazio");
  });

  it("maps a server refusal of one file to pt-PT and retries only that file", async () => {
    let attempt = 0;
    const api = fakeApi({
      upload: vi.fn(async (_token, index) => {
        attempt += 1;
        return index === 1 && attempt <= 2
          ? fail("unsupported_type", 415)
          : { ok: true as const, value: null };
      }),
    });
    const { container } = mount(2, api);
    fillRow(container, 0, "Ana Silva");
    fillRow(container, 1, "Rui Silva");
    chooseFiles(control(container, 0, "files"), [file("a.pdf", 10, "application/pdf")]);
    chooseFiles(control(container, 1, "files"), [file("b.pdf", 10, "application/pdf")]);
    await send(container);
    expect(container.querySelectorAll(".tf-status")[1]?.textContent).toContain(
      "b.pdf: Tipo de ficheiro não aceite. Envie PDF, JPG ou PNG.",
    );
    expect(container.querySelector(".tf-message")?.textContent).toContain(
      "alguns ficheiros falharam",
    );

    await send(container);
    expect(api.action).toHaveBeenCalledTimes(1);
    expect(api.upload).toHaveBeenCalledTimes(3);
    expect(container.querySelector(".tf-message")?.textContent).toContain("Dados enviados");
  });

  it("a refused data send says why and lets the person try again", async () => {
    const api = fakeApi({ action: vi.fn(async () => fail("network", 0)) });
    const { container } = mount(1, api);
    fillRow(container, 0, "Ana Silva");
    await send(container);
    expect(container.querySelector(".tf-message")?.textContent).toBe(
      "Não foi possível enviar, tente novamente.",
    );
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
    expect(control(container, 0, "name").disabled).toBe(false);
  });
});
