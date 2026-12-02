// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  renderForm,
  renderFormPreview,
  styleVariables,
  type RenderDefinition,
} from "../src/index.js";

const definition = (overrides: Partial<RenderDefinition> = {}): RenderDefinition => ({
  title: "Pedido de viagem",
  intro: "Conte-nos o que procura.",
  thankYou: "Obrigado! Entraremos em contacto.",
  consentText: "Autorizo o tratamento dos meus dados.",
  style: { primary: "#0f766e", font: "system", radius: 8 },
  fields: [
    { key: "name", label: "Nome completo", type: "text", required: true },
    {
      key: "email",
      label: "Email",
      help: "Indique email ou telefone.",
      type: "text",
      required: false,
    },
    { key: "phone", label: "Telefone", type: "text", required: false },
    { key: "consent", label: "Consentimento", type: "boolean", required: true },
    { key: "destino", label: "Destino", type: "text", required: true, role: "DESTINATION" },
    { key: "datas", label: "Datas", type: "daterange", required: false, role: "TRAVEL_DATES" },
    { key: "adultos", label: "Adultos", type: "number", required: true, role: "ADULTS" },
    { key: "notas", label: "Notas", type: "longtext", required: false },
    { key: "saida", label: "Saída", type: "date", required: false },
    { key: "tipo", label: "Tipo", type: "select", required: false, options: ["Praia", "Cidade"] },
    {
      key: "extras",
      label: "Extras",
      type: "multiselect",
      required: false,
      options: ["Seguro", "Carro"],
    },
    { key: "newsletter", label: "Quero novidades", type: "boolean", required: false },
    { key: "pais", label: "País", type: "country", required: false },
  ],
  ...overrides,
});

const mount = (): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  return container;
};
const type = (container: HTMLElement, name: string, value: string): void => {
  const input = container.querySelector<HTMLInputElement>(`[name="${name}"]`);
  if (input === null) throw new Error(`no input ${name}`);
  input.value = value;
};
const submit = (container: HTMLElement): void => {
  container.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }));
};
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const fillValid = (container: HTMLElement): void => {
  type(container, "name", "Marta Quintela");
  type(container, "email", "marta@example.test");
  type(container, "destino", "Açores");
  type(container, "adultos", "2");
  container.querySelector<HTMLInputElement>('[name="consent"]')!.checked = true;
};

afterEach(() => {
  document.body.replaceChildren();
});

describe("renderForm: every field type", () => {
  it("draws accessible labels, help, required marks and each control", () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    expect(container.querySelector("h2")?.textContent).toBe("Pedido de viagem");
    expect(container.querySelector("form")?.getAttribute("aria-labelledby")).toBe(
      container.querySelector("h2")?.id,
    );
    const name = container.querySelector<HTMLInputElement>('[name="name"]')!;
    expect(container.querySelector(`label[for="${name.id}"]`)?.textContent).toContain(
      "Nome completo",
    );
    expect(name.getAttribute("aria-required")).toBe("true");
    expect(container.querySelector(`label[for="${name.id}"] .tos-req`)?.textContent).toBe("*");

    const email = container.querySelector<HTMLInputElement>('[name="email"]')!;
    expect(email.type).toBe("email");
    const helpId = email.getAttribute("aria-describedby")!.split(" ")[0]!;
    expect(container.querySelector(`#${helpId}`)?.textContent).toBe("Indique email ou telefone.");
    expect(container.querySelector<HTMLInputElement>('[name="phone"]')!.type).toBe("tel");
    expect(container.querySelector<HTMLInputElement>('[name="adultos"]')!.type).toBe("number");
    expect(container.querySelector("textarea[name='notas']")).not.toBeNull();
    expect(container.querySelector<HTMLInputElement>('[name="saida"]')!.type).toBe("date");

    const range = container.querySelector('fieldset[data-key="datas"]')!;
    expect(range.querySelector("legend")?.textContent).toBe("Datas");
    expect(range.querySelectorAll("input[type=date]")).toHaveLength(2);

    const select = container.querySelector<HTMLSelectElement>("select[name='tipo']")!;
    expect([...select.options].map((option) => option.value)).toEqual(["", "Praia", "Cidade"]);
    const multi = container.querySelector('fieldset[data-key="extras"]')!;
    expect(multi.querySelectorAll("input[type=checkbox]")).toHaveLength(2);
    expect(container.querySelector<HTMLInputElement>('[name="newsletter"]')!.type).toBe("checkbox");
  });

  it("shows the configurable consent text as the consent label", () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    const consent = container.querySelector<HTMLInputElement>('[name="consent"]')!;
    expect(container.querySelector(`label[for="${consent.id}"]`)?.textContent).toContain(
      "Autorizo o tratamento dos meus dados.",
    );
  });

  it("offers countries by ISO alpha-2 code with Portuguese names", () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    const select = container.querySelector<HTMLSelectElement>("select[name='pais']")!;
    const options = new Map(
      [...select.options].map((option) => [option.value, option.textContent]),
    );
    expect(options.get("PT")).toBe("Portugal");
    expect(options.get("ES")).toBe("Espanha");
    expect(options.get("US")).toMatch(/Estados Unidos/u);
    expect(options.size).toBeGreaterThan(240);
  });

  it("never parses question text as HTML", () => {
    const container = mount();
    const hostile = definition({ title: "<img src=x onerror=alert(1)>" });
    renderForm(container, hostile, { mode: "live" });
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("h2")?.textContent).toBe("<img src=x onerror=alert(1)>");
  });
});

describe("renderForm: validation and submit", () => {
  it("shows pt-PT messages, focuses the first problem and does not call onSubmit", async () => {
    const container = mount();
    const onSubmit = vi.fn();
    renderForm(container, definition(), { mode: "live", onSubmit });
    submit(container);
    await tick();
    expect(onSubmit).not.toHaveBeenCalled();
    const name = container.querySelector<HTMLInputElement>('[name="name"]')!;
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[data-key="name"] .tos-error')?.textContent).toBe(
      "Este campo é obrigatório.",
    );
    expect(container.querySelector('[data-key="consent"] .tos-error')?.textContent).toBe(
      "Tem de aceitar para poder enviar o pedido.",
    );
    expect(container.querySelector('[data-key="email"] .tos-error')?.textContent).toBe(
      "Indique pelo menos o email ou o telefone.",
    );
    expect(container.querySelector(".tos-summary")?.textContent).toBe(
      "Corrija os campos assinalados.",
    );
    expect(document.activeElement).toBe(name);
  });

  it("reports an invalid email and a reversed date range", async () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    fillValid(container);
    type(container, "email", "isto-nao-e-email");
    type(container, "datas_start", "2027-06-10");
    type(container, "datas_end", "2027-06-01");
    submit(container);
    await tick();
    expect(container.querySelector('[data-key="email"] .tos-error')?.textContent).toBe(
      "Indique um email válido.",
    );
    expect(container.querySelector('[data-key="datas"] .tos-error')?.textContent).toMatch(
      /data final/u,
    );
  });

  it("sends normalized answers, then shows the thank-you message", async () => {
    const container = mount();
    const onSubmit = vi.fn(async () => ({ ok: true }) as const);
    renderForm(container, definition(), { mode: "live", onSubmit });
    fillValid(container);
    type(container, "email", "Marta@Example.test");
    type(container, "datas_start", "2027-06-01");
    type(container, "datas_end", "2027-06-10");
    container.querySelector<HTMLInputElement>('[name="extras"][value="Carro"]')!.checked = true;
    submit(container);
    await tick();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Marta Quintela",
        email: "marta@example.test",
        adultos: 2,
        consent: true,
        datas: { start: "2027-06-01", end: "2027-06-10" },
        extras: ["Carro"],
      }),
    );
    expect(container.querySelector("form")?.hidden).toBe(true);
    const thanks = container.querySelector<HTMLElement>(".tos-thanks")!;
    expect(thanks.hidden).toBe(false);
    expect(thanks.textContent).toBe("Obrigado! Entraremos em contacto.");
    expect(document.activeElement).toBe(thanks);
  });

  it("shows the server's message and issues and lets the visitor try again", async () => {
    const container = mount();
    const onSubmit = vi.fn().mockResolvedValue({
      ok: false,
      message: "Tente mais tarde.",
      issues: [{ key: "phone", code: "invalid_phone" }],
    });
    renderForm(container, definition(), { mode: "live", onSubmit });
    fillValid(container);
    submit(container);
    await tick();
    expect(container.querySelector(".tos-fail")?.textContent).toBe("Tente mais tarde.");
    expect(container.querySelector('[data-key="phone"] .tos-error')?.textContent).toMatch(
      /telefone válido/u,
    );
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(false);
  });

  it("falls back to a generic message when sending throws", async () => {
    const container = mount();
    renderForm(container, definition(), {
      mode: "live",
      onSubmit: () => Promise.reject(new Error("offline")),
    });
    fillValid(container);
    submit(container);
    await tick();
    expect(container.querySelector(".tos-fail")?.textContent).toBe(
      "Não foi possível enviar o pedido. Tente novamente.",
    );
  });
});

describe("preview mode and style", () => {
  it("disables the submit button, explains why and never sends", async () => {
    const container = mount();
    const onSubmit = vi.fn();
    renderForm(container, definition(), { mode: "preview", onSubmit });
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    expect(container.querySelector(".tos-note")?.textContent).toBe(
      "Pré-visualização — o envio está desativado.",
    );
    submit(container);
    await tick();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("renderFormPreview is the preview mode and destroy empties the container", () => {
    const container = mount();
    const preview = renderFormPreview(container, definition());
    expect(container.querySelector<HTMLButtonElement>("button[type=submit]")!.disabled).toBe(true);
    preview.destroy();
    expect(container.childNodes).toHaveLength(0);
  });

  it("applies the style as custom properties on the form root only", () => {
    const container = mount();
    renderForm(
      container,
      definition({ style: { primary: "#1d4ed8", font: "serif", radius: 20 } }),
      {
        mode: "live",
      },
    );
    const root = container.querySelector<HTMLElement>(".tos-form")!;
    expect(root.style.getPropertyValue("--tos-primary")).toBe("#1d4ed8");
    expect(root.style.getPropertyValue("--tos-radius")).toBe("20px");
    expect(root.style.getPropertyValue("--tos-font")).toMatch(/Georgia/u);
    expect(root.style.getPropertyValue("--tos-on-primary")).toBe("#ffffff");
    expect(container.style.getPropertyValue("--tos-primary")).toBe("");
  });

  it("falls back to safe values for a bad colour, font or radius and picks readable text", () => {
    const vars = styleVariables({
      primary: "red;} body{display:none",
      font: "comic" as never,
      radius: 99,
    });
    expect(vars["--tos-primary"]).toBe("#0f766e");
    expect(vars["--tos-radius"]).toBe("24px");
    expect(vars["--tos-font"]).toMatch(/system-ui/u);
    expect(
      styleVariables({ primary: "#fde047", font: "system", radius: 0 })["--tos-on-primary"],
    ).toBe("#111827");
  });

  it("looks fonts up by own property only", () => {
    expect(
      styleVariables({ primary: "#0f766e", font: "constructor" as never, radius: 8 })["--tos-font"],
    ).toMatch(/system-ui/u);
  });

  it("marks the form language as pt-PT", () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    expect(container.querySelector(".tos-form")!.getAttribute("lang")).toBe("pt-PT");
  });
});

describe("styles without an inline style element", () => {
  it("adopts one constructed stylesheet per document when the browser supports it", () => {
    const sheets: unknown[] = [];
    const replaceSync = vi.fn();
    vi.stubGlobal(
      "CSSStyleSheet",
      class {
        replaceSync = replaceSync;
      },
    );
    Object.defineProperty(document, "adoptedStyleSheets", {
      configurable: true,
      get: () => sheets,
      set: (value: unknown[]) => {
        sheets.splice(0, sheets.length, ...value);
      },
    });
    try {
      const first = mount();
      renderForm(first, definition(), { mode: "live" });
      renderForm(mount(), definition(), { mode: "live" });
      expect(first.querySelector("style")).toBeNull();
      expect(sheets).toHaveLength(1);
      expect(replaceSync).toHaveBeenCalledWith(expect.stringContaining(".tos-form"));
    } finally {
      Reflect.deleteProperty(document, "adoptedStyleSheets");
      vi.unstubAllGlobals();
    }
  });

  it("falls back to a style element where constructed stylesheets do not exist", () => {
    const container = mount();
    renderForm(container, definition(), { mode: "live" });
    expect(container.querySelector(".tos-form style")?.textContent).toContain(".tos-form");
  });
});
