// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderProposalPage } from "../../admin-api/src/proposal-page-renderer.js";
import { sampleProposal } from "../../admin-api/test/proposal-fixture.js";
import { tokenFromHash, startPage } from "../src/page.js";
import { renderQuote } from "../src/proposal-page.js";
import { chooseFiles, fail, fakeApi, file, flush, ok, quoteReply, TOKEN, tokens } from "./fakes.js";

const now = (): Date => new Date("2027-02-01T10:00:00Z");

const draw = (reply = quoteReply(), api = fakeApi()) => {
  const root = document.createElement("div");
  document.body.append(root);
  const deps = { api, tokens: tokens(), now };
  const reload = vi.fn(async () => undefined);
  renderQuote(root, TOKEN, reply, deps, reload);
  return { root, api, reload };
};

const textOf = (html: string): string =>
  new DOMParser().parseFromString(html, "text/html").body.textContent;

afterEach(() => {
  document.body.replaceChildren();
});

describe("proposal page", () => {
  it("draws the proposal with the accept and change-request forms", () => {
    const { root } = draw();
    expect(root.querySelector("h1")?.textContent).toBe("Madeira ao ritmo do Atlântico");
    expect(root.querySelector('form[data-public-action="accept"]')).not.toBeNull();
    expect(root.querySelector('form[data-public-action="request-changes"]')).not.toBeNull();
    expect(root.querySelector("#proximos-passos")).toBeNull();
    expect(root.querySelector("[style]")).toBeNull();
  });

  it("says the same as the staff-network page for the same proposal", () => {
    const { root } = draw();
    const lan = textOf(
      renderProposalPage({
        payload: sampleProposal(),
        token: TOKEN,
        isLatest: true,
        state: "SENT",
        accepted: null,
        flash: null,
        today: "2027-02-01",
      }),
    );
    const publicText = root.textContent;
    for (const sentence of [
      "O essencial, num relance",
      "Preço total",
      "Sinal de",
      "Preços e serviços sujeitos a disponibilidade no momento da reserva.",
      "Li e aceito a proposta e as condições.",
    ]) {
      expect(lan).toContain(sentence);
      expect(publicText).toContain(sentence);
    }
  });

  it("accepted: banner and Próximos passos with one block per expected traveller", () => {
    const { root } = draw(quoteReply({ accepted: true }));
    expect(root.textContent).toContain("Proposta aceite — obrigado!");
    expect(root.querySelector("#proximos-passos")?.textContent).toContain("Próximos passos");
    expect(root.querySelector("#proximos-passos")?.textContent).toContain("Pague o sinal de");
    expect(root.querySelector('form[data-public-action="accept"]')).toBeNull();
    expect(root.querySelectorAll(".tf-row")).toHaveLength(2);
  });

  it("superseded and expired links carry no proposal and say why", () => {
    const superseded = draw({
      kind: "QUOTE",
      payload: null,
      state: { latest: false, expired: false, accepted: false },
    });
    expect(superseded.root.textContent).toBe(
      "Esta proposta foi atualizada. Peça o link mais recente à agência.",
    );
    const expired = draw({
      kind: "QUOTE",
      payload: null,
      state: { latest: true, expired: true, accepted: false },
    });
    expect(expired.root.textContent).toContain("Esta proposta expirou.");
    expect(expired.root.querySelector("form")).toBeNull();
  });

  it("accepting needs a name and the confirmation, then sends ACCEPT and reloads", async () => {
    const { root, api, reload } = draw();
    const form = root.querySelector<HTMLFormElement>('form[data-public-action="accept"]')!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(api.action).not.toHaveBeenCalled();
    expect(form.querySelector("[data-msg]")?.textContent).toContain("Indique o seu nome completo");

    (form.elements.namedItem("name") as HTMLInputElement).value = "Maria Silva";
    (form.elements.namedItem("confirm") as HTMLInputElement).checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(api.action).toHaveBeenCalledWith(TOKEN, "ACCEPT", {}, "turnstile-token");
    expect(reload).toHaveBeenCalled();
  });

  it("explains a refused accept in plain words", async () => {
    const { root } = draw(
      quoteReply(),
      fakeApi({ action: vi.fn(async () => fail("refused", 409)) }),
    );
    const form = root.querySelector<HTMLFormElement>('form[data-public-action="accept"]')!;
    (form.elements.namedItem("name") as HTMLInputElement).value = "Maria Silva";
    (form.elements.namedItem("confirm") as HTMLInputElement).checked = true;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(form.querySelector("[data-msg]")?.textContent).toContain("Já não é possível");
  });

  it("request changes: at most 2000 characters, sent as plain text", async () => {
    const { root, api } = draw();
    const form = root.querySelector<HTMLFormElement>('form[data-public-action="request-changes"]')!;
    const area = form.elements.namedItem("text") as HTMLTextAreaElement;
    expect(area.getAttribute("maxlength")).toBe("2000");

    area.value = "x".repeat(2001);
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(api.action).not.toHaveBeenCalled();
    expect(form.querySelector("[data-msg]")?.textContent).toContain("demasiado longo");

    area.value = "  Quero um hotel mais perto da praia.  ";
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(api.action).toHaveBeenCalledWith(
      TOKEN,
      "REQUEST_CHANGES",
      { text: "Quero um hotel mais perto da praia." },
      "turnstile-token",
    );
    expect(form.querySelector("[data-msg]")?.textContent).toContain("Pedido enviado");

    area.value = "y".repeat(2000);
    area.dispatchEvent(new Event("input"));
    expect(form.querySelector("[data-count]")?.textContent).toBe("2000");
  });

  it("an empty change request is not sent", () => {
    const { root, api } = draw();
    const form = root.querySelector<HTMLFormElement>('form[data-public-action="request-changes"]')!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(api.action).not.toHaveBeenCalled();
  });
});

describe("page start", () => {
  it("reads the token from the fragment only", () => {
    expect(tokenFromHash(`#${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash("")).toBeNull();
    expect(tokenFromHash("#curto")).toBeNull();
    expect(tokenFromHash(`?t=${TOKEN}`)).toBeNull();
  });

  it("an address without a valid token never calls the server", async () => {
    const root = document.createElement("div");
    const api = fakeApi();
    await startPage(root, document.createElement("div"), "", { api });
    expect(api.pageData).not.toHaveBeenCalled();
    expect(root.textContent).toContain("Esta ligação não existe, expirou ou foi revogada.");
  });

  it("loads the page for the token and draws a quote", async () => {
    const root = document.createElement("div");
    const api = fakeApi({ pageData: vi.fn(async () => ok(quoteReply())) });
    await startPage(root, document.createElement("div"), `#${TOKEN}`, {
      api,
      tokens: tokens(),
      now,
    });
    expect(api.pageData).toHaveBeenCalledWith(TOKEN);
    expect(root.querySelector("h1")?.textContent).toContain("Madeira");
  });

  it("a down server offers to try again; an unknown link does not", async () => {
    const root = document.createElement("div");
    const down = fakeApi({ pageData: vi.fn(async () => fail("network", 0)) });
    await startPage(root, document.createElement("div"), `#${TOKEN}`, { api: down });
    expect(root.textContent).toContain("Não foi possível enviar, tente novamente.");
    expect(root.querySelector("button")).not.toBeNull();
    const gone = fakeApi({ pageData: vi.fn(async () => fail("not_found", 404)) });
    await startPage(root, document.createElement("div"), `#${TOKEN}`, { api: gone });
    expect(root.querySelector("button")).toBeNull();
    expect(root.textContent).toContain("Esta ligação não existe");
  });

  it("an upload helper chooses files without touching the network", () => {
    const input = document.createElement("input");
    chooseFiles(input, [file("a.pdf")]);
    expect(input.files).toHaveLength(1);
  });
});
