// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TurnstileUnavailableError } from "../src/turnstile.js";
import { mountAll } from "../src/widget.js";
import { fail, fakeApi, flush, ok, tokens } from "./fakes.js";

const definition = {
  formId: "f",
  slug: "pedido-ferias",
  version: 1,
  title: "Pedido de viagem",
  intro: "Conte-nos o que procura.",
  thankYou: "Obrigado! Entraremos em contacto.",
  consentText: "Autorizo o tratamento dos meus dados.",
  style: { primary: "#0f766e", font: "system", radius: 8 },
  fields: [
    { key: "name", label: "Nome completo", type: "text", required: true },
    { key: "email", label: "Email", type: "text", required: false },
    { key: "phone", label: "Telefone", type: "text", required: false },
    { key: "consent", label: "Consentimento", type: "boolean", required: true },
    { key: "notas", label: "Notas", type: "longtext", required: false },
  ],
};

const host = (): HTMLElement => {
  const element = document.createElement("div");
  element.setAttribute("data-travelos-form", "pedido-ferias");
  document.body.append(element);
  return element;
};

const type = (label: string, value: string): void => {
  const input = [...document.querySelectorAll("label")].find((candidate) =>
    candidate.textContent.startsWith(label),
  )?.control as HTMLInputElement;
  input.value = value;
};
const submit = async (): Promise<void> => {
  document
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await flush();
};

const mount = async (api = fakeApi()) => {
  const element = host();
  await mountAll(document, { api, tokens: () => tokens() });
  return { element, api };
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  document.body.replaceChildren();
});

const published = () => ok({ slug: "pedido-ferias", version: 1, definition });

describe("website widget", () => {
  it("fetches the definition and draws the form into the marked element", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    const { element } = await mount(api);
    expect(api.formDefinition).toHaveBeenCalledWith("pedido-ferias");
    expect(element.querySelector("h2")?.textContent).toBe("Pedido de viagem");
    expect(element.querySelector(".tos-form")?.getAttribute("lang")).toBe("pt-PT");
  });

  it("mounts every marked element once", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    host();
    host();
    await mountAll(document, { api, tokens: () => tokens() });
    await mountAll(document, { api, tokens: () => tokens() });
    expect(api.formDefinition).toHaveBeenCalledTimes(2);
  });

  it("blocks sending without email or phone, and without consent", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    await mount(api);
    type("Nome completo", "Ana Silva");
    await submit();
    expect(api.submitForm).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Indique pelo menos o email ou o telefone.");
    expect(document.body.textContent).toContain("Tem de aceitar para poder enviar o pedido.");
  });

  it("sends with a Turnstile token and shows the thank-you", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    await mount(api);
    type("Nome completo", "Ana Silva");
    type("Email", "ana@example.test");
    (document.querySelector("input[name=consent]") as HTMLInputElement).checked = true;
    await submit();
    expect(api.submitForm).toHaveBeenCalledWith(
      "pedido-ferias",
      expect.objectContaining({ name: "Ana Silva", email: "ana@example.test", consent: true }),
      "turnstile-token",
    );
    expect(document.querySelector(".tos-thanks")?.textContent).toBe(
      "Obrigado! Entraremos em contacto.",
    );
    expect(localStorage.getItem("travelos-form-draft:pedido-ferias")).toBeNull();
  });

  it("keeps the draft and says so when the network fails, and restores it next time", async () => {
    const api = fakeApi({
      formDefinition: vi.fn(async () => published()),
      submitForm: vi.fn(async () => fail("network", 0)),
    });
    await mount(api);
    type("Nome completo", "Ana Silva");
    type("Telefone", "+351 912 345 678");
    (document.querySelector("input[name=consent]") as HTMLInputElement).checked = true;
    await submit();
    expect(document.body.textContent).toContain("Não foi possível enviar, tente novamente.");
    const saved = JSON.parse(localStorage.getItem("travelos-form-draft:pedido-ferias") ?? "{}");
    expect(saved).toMatchObject({ name: "Ana Silva", phone: "+351 912 345 678", consent: true });

    document.body.replaceChildren();
    await mount(fakeApi({ formDefinition: vi.fn(async () => published()) }));
    expect((document.querySelector("input[name=name]") as HTMLInputElement).value).toBe(
      "Ana Silva",
    );
    expect((document.querySelector("input[name=consent]") as HTMLInputElement).checked).toBe(true);
  });

  it("shows server-side problems next to the fields", async () => {
    const api = fakeApi({
      formDefinition: vi.fn(async () => published()),
      submitForm: vi.fn(async () => ({
        ok: false as const,
        kind: "invalid" as const,
        status: 422,
        issues: [{ key: "email", code: "invalid_email" }],
      })),
    });
    await mount(api);
    type("Nome completo", "Ana Silva");
    type("Email", "ana@example.test");
    (document.querySelector("input[name=consent]") as HTMLInputElement).checked = true;
    await submit();
    expect(document.body.textContent).toContain("Indique um email válido.");
  });

  it("says the form is unavailable for an unknown form, without throwing", async () => {
    await mount(fakeApi());
    expect(document.body.textContent).toContain("Este formulário não está disponível");
  });

  it("offline: keeps the draft and says so without asking Turnstile", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    const source = tokens();
    host();
    await mountAll(document, { api, tokens: () => source });
    type("Nome completo", "Ana Silva");
    type("Telefone", "+351 912 345 678");
    (document.querySelector("input[name=consent]") as HTMLInputElement).checked = true;
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await submit();
    expect(source.getToken).not.toHaveBeenCalled();
    expect(api.submitForm).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Não foi possível enviar, tente novamente.");
    expect(localStorage.getItem("travelos-form-draft:pedido-ferias")).toContain("Ana Silva");
  });

  it("a Turnstile script that cannot load counts as a network failure", async () => {
    const api = fakeApi({ formDefinition: vi.fn(async () => published()) });
    host();
    await mountAll(document, {
      api,
      tokens: () => ({
        getToken: async () => {
          throw new TurnstileUnavailableError("blocked");
        },
      }),
    });
    type("Nome completo", "Ana Silva");
    type("Telefone", "+351 912 345 678");
    (document.querySelector("input[name=consent]") as HTMLInputElement).checked = true;
    await submit();
    expect(document.body.textContent).toContain("Não foi possível enviar, tente novamente.");
    expect(localStorage.getItem("travelos-form-draft:pedido-ferias")).toContain("Ana Silva");
  });
});
