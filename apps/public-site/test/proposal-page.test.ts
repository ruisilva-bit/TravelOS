// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderProposalPage } from "../../admin-api/src/proposal-page-renderer.js";
import { sampleProposal } from "../../../packages/proposal-renderer/test/proposal-fixture.js";
import { tokenFromHash, startPage } from "../src/page.js";
import { renderQuote } from "../src/proposal-page.js";
import { chooseFiles, fail, fakeApi, file, flush, ok, quoteReply, TOKEN, tokens } from "./fakes.js";

const now = (): Date => new Date("2027-02-01T10:00:00Z");

const draw = async (reply = quoteReply(), api = fakeApi()) => {
  const root = document.createElement("div");
  document.body.append(root);
  const deps = { api, tokens: tokens(), now };
  const reload = vi.fn(async () => undefined);
  await renderQuote(root, TOKEN, reply, deps, reload);
  return { root, api, reload };
};

const textOf = (html: string): string =>
  new DOMParser().parseFromString(html, "text/html").body.textContent;

afterEach(() => {
  document.body.replaceChildren();
});

describe("proposal page", () => {
  it("draws the proposal with the accept and change-request forms", async () => {
    const { root } = await draw();
    expect(root.querySelector("h1")?.textContent).toBe("Madeira ao ritmo do Atlântico");
    expect(root.querySelector('form[data-public-action="accept"]')).not.toBeNull();
    expect(root.querySelector('form[data-public-action="request-changes"]')).not.toBeNull();
    expect(root.querySelector("#proximos-passos")).toBeNull();
    expect(root.querySelector("[style]")).toBeNull();
  });

  it("says the same as the staff-network page for the same proposal", async () => {
    const { root } = await draw();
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

  it("accepted: banner and Próximos passos with one block per expected traveller", async () => {
    const { root } = await draw(quoteReply({ accepted: true }));
    expect(root.textContent).toContain("Proposta aceite — obrigado!");
    expect(root.querySelector("#proximos-passos")?.textContent).toContain("Próximos passos");
    expect(root.querySelector("#proximos-passos")?.textContent).toContain("Pague o sinal de");
    expect(root.querySelector('form[data-public-action="accept"]')).toBeNull();
    expect(root.querySelectorAll(".tf-row")).toHaveLength(2);
  });

  it("superseded and expired links carry no proposal and say why", async () => {
    const superseded = await draw({
      kind: "QUOTE",
      payload: null,
      state: { latest: false, expired: false, accepted: false, expiresAt: null },
    });
    expect(superseded.root.textContent).toBe(
      "Esta proposta foi atualizada. Peça o link mais recente à agência.",
    );
    const expired = await draw({
      kind: "QUOTE",
      payload: null,
      state: { latest: true, expired: true, accepted: false, expiresAt: null },
    });
    expect(expired.root.textContent).toContain("Esta proposta expirou.");
    expect(expired.root.querySelector("form")).toBeNull();
  });

  it("accepting needs a name and the confirmation, then sends ACCEPT and reloads", async () => {
    const { root, api, reload } = await draw();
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
    const { root } = await draw(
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
    const { root, api } = await draw();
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

  it("an empty change request is not sent", async () => {
    const { root, api } = await draw();
    const form = root.querySelector<HTMLFormElement>('form[data-public-action="request-changes"]')!;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(api.action).not.toHaveBeenCalled();
  });
});

describe("snapshot checks", () => {
  type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
  const withPayload = (change: (payload: Record<string, Json>) => void) => {
    const payload = JSON.parse(JSON.stringify(sampleProposal())) as Record<string, Json>;
    change(payload);
    return { ...quoteReply(), payload };
  };
  const UNAVAILABLE = "Esta ligação não existe, expirou ou foi revogada.";

  it("shows the unavailable notice for anything that is not exactly the contract", async () => {
    const bad = [
      withPayload((p) => (p["quote"]["adults"] = "<img src=x onerror=alert(1)>")),
      withPayload((p) => (p["quote"]["children"] = "1")),
      withPayload((p) => (p["quote"]["heroImageUrl"] = "javascript:alert(1)")),
      withPayload(
        (p) => (p["accommodations"][0]["imageUrl"] = "http://insecure.example.test/a.jpg"),
      ),
      withPayload((p) => (p["supplierCost"] = "1")),
      withPayload((p) => (p["totals"]["deposit"]["minorUnits"] = 12.5)),
      { ...quoteReply(), payload: "texto" },
      { ...quoteReply(), payload: [] },
    ];
    for (const reply of bad) {
      const { root } = await draw(reply);
      expect(root.textContent).toBe(UNAVAILABLE);
      expect(root.querySelector("form, img")).toBeNull();
    }
  });

  it("escapes hostile text that the contract allows", async () => {
    const { root } = await draw(
      withPayload((p) => {
        p["quote"]["title"] = "<img src=x onerror=alert(1)>";
        p["quote"]["intro"] = '"><script>alert(2)</script>';
        p["agency"]["displayName"] = "<svg onload=alert(3)>";
      }),
    );
    expect(root.querySelector("img[onerror], script, svg")).toBeNull();
    expect(root.querySelector("h1")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });

  it("an expired link hides the proposal and the forms even when a payload came along, and names the day", async () => {
    const { root } = await draw(quoteReply({ expired: true, expiresAt: "2027-03-15T12:00:00Z" }));
    expect(root.textContent).toBe(
      "Esta proposta expirou em 15 de março de 2027. Contacte a agência para uma nova validade.",
    );
    expect(root.querySelector("form")).toBeNull();
  });

  it("shows the payment block from the snapshot after acceptance", async () => {
    const { root } = await draw(
      withPayload((p) => {
        p["payment"] = {
          currency: "EUR",
          depositMinor: "103500",
          balanceMinor: "241500",
          iban: "PT50000201231234567890154",
          beneficiary: "Agência Exemplo Viagens",
        };
      }),
    );
    expect(root.querySelector("#proximos-passos")).toBeNull();
    const accepted = await draw({
      ...withPayload(
        (p) =>
          (p["payment"] = {
            currency: "EUR",
            iban: "PT50000201231234567890154",
            beneficiary: "Agência Exemplo Viagens",
          }),
      ),
      state: { latest: true, expired: false, accepted: true, expiresAt: null },
    });
    expect(accepted.root.querySelector(".iban")?.textContent).toBe(
      "PT50 0002 0123 1234 5678 9015 4",
    );
  });

  it("an expired proposal names its validity date, and falls back to the link's expiry without a proposal", async () => {
    const withProposal = await draw(
      quoteReply({ expired: true, expiresAt: "2027-01-10T12:00:00Z" }),
    );
    expect(withProposal.root.textContent).toContain("expirou em 15 de março de 2027");
    const withoutProposal = await draw({
      kind: "QUOTE",
      payload: null,
      state: { latest: true, expired: true, accepted: false, expiresAt: "2027-02-10T12:00:00Z" },
    });
    expect(withoutProposal.root.textContent).toContain("expirou em 10 de fevereiro de 2027");
  });

  it("after the data was sent from this browser it says thank you, with a way to send again", async () => {
    sessionStorage.clear();
    const first = await draw(quoteReply({ accepted: true }));
    expect(first.root.querySelector(".tf-done")).toBeNull();
    const form = first.root.querySelector("form.tf")!;
    const row = (name: string) => form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
    for (const [i, el] of form.querySelectorAll(".tf-row").entries()) {
      const f = (n: string) => el.querySelector<HTMLInputElement>(`[name=${n}]`)!;
      f("name").value = `Viajante ${String(i)}`;
      f("birthDate").value = "1985-04-12";
      f("nationality").value = "PT";
      f("documentType").value = "PASSPORT";
      f("documentNumber").value = "P1";
      f("documentExpiry").value = "2031-09-30";
    }
    void row;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    // The flag key is a SHA-256 digest (crypto.subtle is async), so wait for it instead of assuming one tick.
    await vi.waitFor(() => {
      expect(sessionStorage.length).toBe(1);
    });
    const keys = Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i));
    const digest = createHash("sha256").update(TOKEN).digest("hex");
    expect(keys).toEqual([`travelos-traveller-data-sent:${digest.slice(0, 16)}`]);
    expect(keys.join("")).not.toContain(TOKEN.slice(0, 10));
    const again = await draw(quoteReply({ accepted: true }));
    expect(again.root.querySelector(".tf-done")?.textContent).toContain(
      "Dados enviados — obrigado.",
    );
    expect(again.root.querySelector("form.tf")).toBeNull();
    again.root.querySelector<HTMLButtonElement>(".tf-done button")!.click();
    expect(again.root.querySelector("form.tf")).not.toBeNull();
    sessionStorage.clear();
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
