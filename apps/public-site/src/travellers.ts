import { countryOptions } from "@travelos/form-widget";

import type { PublicApi } from "./api.js";
import { h } from "./dom.js";
import { failureMessage } from "./messages.js";
import { tokenFailureKind, type TokenSource } from "./turnstile.js";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ACCEPT = ".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png";
const ALLOWED_EXTENSIONS = ["pdf", "jpg", "jpeg", "png"];
const ALLOWED_MIME = ["application/pdf", "image/jpeg", "image/png"];

export interface TravellerDeps {
  readonly api: PublicApi;
  readonly tokens: TokenSource;
  readonly token: string;
  /** Today in ISO form, for the "born in the past" check. */
  readonly today: string;
  /** The data of this link was already sent from this browser: show a thank-you with a way to send again. */
  readonly alreadySent?: boolean;
  /** Called once the data was accepted by the server. */
  readonly onSent?: () => void;
}

/** The first problem with a file chosen on the visitor's side, in pt-PT, or null when it is fine. */
export const checkFile = (file: { name: string; size: number; type: string }): string | null => {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const typeOk = file.type === "" || ALLOWED_MIME.includes(file.type);
  if (!ALLOWED_EXTENSIONS.includes(extension) || !typeOk) {
    return `${file.name}: tipo de ficheiro não aceite. Envie PDF, JPG ou PNG.`;
  }
  if (file.size === 0) return `${file.name}: o ficheiro está vazio.`;
  if (file.size > MAX_FILE_BYTES) {
    return `${file.name}: o ficheiro é demasiado grande. O máximo é 10 MB por ficheiro.`;
  }
  return null;
};

interface Row {
  readonly fieldset: HTMLFieldSetElement;
  readonly inputs: Readonly<Record<string, HTMLInputElement | HTMLSelectElement>>;
  readonly files: HTMLInputElement;
  readonly status: HTMLElement;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/u;

const field = (
  id: string,
  label: string,
  control: HTMLInputElement | HTMLSelectElement,
): HTMLElement => {
  control.id = id;
  return h("div", { class: "tf-field" }, h("label", { for: id }, label), control);
};

const buildRow = (index: number, countries: ReturnType<typeof countryOptions>): Row => {
  const id = (name: string): string => `trav-${String(index)}-${name}`;
  const name = h("input", { type: "text", name: "name", maxlength: "200", autocomplete: "off" });
  const birthDate = h("input", { type: "date", name: "birthDate" });
  const nationality = h(
    "select",
    { name: "nationality" },
    h("option", { value: "" }, "Escolha…"),
    ...countries.map((country) => h("option", { value: country.code }, country.name)),
  );
  const documentType = h(
    "select",
    { name: "documentType" },
    h("option", { value: "" }, "Escolha…"),
    h("option", { value: "PASSPORT" }, "Passaporte"),
    h("option", { value: "ID_CARD" }, "Cartão de identificação"),
  );
  const documentNumber = h("input", { type: "text", name: "documentNumber", maxlength: "40" });
  const documentExpiry = h("input", { type: "date", name: "documentExpiry" });
  const files = h("input", { type: "file", name: "files", accept: ACCEPT, multiple: true });
  const status = h("p", { class: "tf-status", role: "status" });
  const fieldset = h(
    "fieldset",
    { class: "tf-row" },
    h("legend", {}, `Viajante ${String(index + 1)}`),
    field(id("name"), "Nome como no documento", name),
    field(id("birth"), "Data de nascimento", birthDate),
    field(id("nat"), "Nacionalidade", nationality),
    field(id("type"), "Tipo de documento", documentType),
    field(id("number"), "Número do documento", documentNumber),
    field(id("expiry"), "Validade do documento", documentExpiry),
    h(
      "div",
      { class: "tf-field" },
      h("label", { for: id("files") }, "Cópia do documento (PDF, JPG ou PNG, até 10 MB cada)"),
      files,
    ),
    status,
  );
  files.id = id("files");
  return {
    fieldset,
    inputs: { name, birthDate, nationality, documentType, documentNumber, documentExpiry },
    files,
    status,
  };
};

/** The problem with one traveller's data, or null. */
const checkRow = (row: Row, today: string): string | null => {
  const value = (key: string): string => (row.inputs[key]?.value ?? "").trim();
  if (value("name") === "") return "Indique o nome como está no documento.";
  if (!ISO.test(value("birthDate")) || value("birthDate") >= today) {
    return "Indique uma data de nascimento válida.";
  }
  if (value("nationality") === "") return "Escolha a nacionalidade.";
  if (value("documentType") === "") return "Escolha o tipo de documento.";
  if (value("documentNumber") === "") return "Indique o número do documento.";
  if (!ISO.test(value("documentExpiry"))) return "Indique a validade do documento.";
  for (const file of row.files.files ?? []) {
    const problem = checkFile(file);
    if (problem !== null) return problem;
  }
  return null;
};

/**
 * The traveller data form (one block per expected traveller) with document uploads. The data goes first;
 * once it is accepted the fields lock and only files that failed are sent again on a retry.
 */
export const mountTravellerForm = (
  container: HTMLElement,
  count: number,
  deps: TravellerDeps,
): void => {
  const countries = countryOptions();
  const rows = Array.from({ length: count }, (_, index) => buildRow(index, countries));
  const message = h("p", { class: "tf-message", role: "status" });
  const submit = h("button", { type: "submit", class: "tf-button" }, "Enviar dados dos viajantes");
  const form = h(
    "form",
    { class: "tf", novalidate: true, "aria-label": "Dados dos viajantes" },
    h("h3", {}, "Dados dos viajantes"),
    h(
      "p",
      { class: "desc" },
      "Preencha um bloco por viajante, tal como consta no documento de viagem.",
    ),
    ...rows.map((row) => row.fieldset),
    message,
    submit,
  );
  if (deps.alreadySent === true) {
    const again = h("button", { type: "button", class: "tf-button" }, "Enviar de novo");
    const done = h(
      "div",
      { class: "tf-done", role: "status" },
      h("h3", {}, "Dados enviados — obrigado."),
      h(
        "p",
        { class: "desc" },
        "Se precisar de corrigir alguma coisa, pode enviar os dados outra vez.",
      ),
      again,
    );
    again.addEventListener("click", () => container.replaceChildren(form));
    container.replaceChildren(done);
  } else {
    container.replaceChildren(form);
  }

  let dataSent = false;
  let busy = false;
  /** Files still to send, per traveller. Filled on the first send; afterwards only failures stay in it. */
  let queue: Map<number, File[]> | null = null;
  for (const [index, row] of rows.entries()) {
    row.files.addEventListener("change", () => {
      if (queue !== null) queue.set(index, [...(row.files.files ?? [])]);
    });
  }

  const say = (text: string, tone: "ok" | "bad"): void => {
    message.textContent = text;
    message.className = `tf-message ${tone}`;
  };

  const sendFiles = async (): Promise<boolean> => {
    queue ??= new Map(rows.map((row, index) => [index, [...(row.files.files ?? [])]]));
    let allOk = true;
    for (const [index, row] of rows.entries()) {
      const stillFailing: File[] = [];
      const errors: string[] = [];
      let sent = 0;
      for (const file of queue.get(index) ?? []) {
        let result;
        try {
          result = await deps.api.upload(deps.token, index, file, await deps.tokens.getToken());
        } catch (error) {
          result = { ok: false, kind: tokenFailureKind(error), status: 0 } as const;
        }
        if (result.ok) sent += 1;
        else {
          stillFailing.push(file);
          errors.push(`${file.name}: ${failureMessage(result.kind)}`);
        }
      }
      queue.set(index, stillFailing);
      row.status.textContent =
        errors.length > 0
          ? errors.join(" ")
          : sent > 0
            ? `${String(sent)} ficheiro${sent === 1 ? "" : "s"} enviado${sent === 1 ? "" : "s"}.`
            : "";
      row.status.className = `tf-status ${errors.length > 0 ? "bad" : "ok"}`;
      if (errors.length > 0) allOk = false;
    }
    return allOk;
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy) return;
    void (async () => {
      busy = true;
      submit.disabled = true;
      say("A enviar…", "ok");
      try {
        if (!dataSent) {
          for (const [index, row] of rows.entries()) {
            const problem = checkRow(row, deps.today);
            if (problem !== null) {
              say(`Viajante ${String(index + 1)}: ${problem}`, "bad");
              return;
            }
          }
          const travellers = rows.map((row) => {
            const value = (key: string): string => (row.inputs[key]?.value ?? "").trim();
            return {
              name: value("name"),
              birthDate: value("birthDate"),
              nationality: value("nationality").toUpperCase(),
              documentType: value("documentType"),
              documentNumber: value("documentNumber"),
              documentExpiry: value("documentExpiry"),
            };
          });
          let proof: string;
          try {
            proof = await deps.tokens.getToken();
          } catch (error) {
            say(failureMessage(tokenFailureKind(error)), "bad");
            return;
          }
          const result = await deps.api.action(deps.token, "TRAVELLER_DATA", { travellers }, proof);
          if (!result.ok) {
            say(failureMessage(result.kind), "bad");
            return;
          }
          dataSent = true;
          deps.onSent?.();
          for (const row of rows) {
            for (const control of Object.values(row.inputs)) control.disabled = true;
          }
        }
        const filesOk = await sendFiles();
        if (filesOk) {
          say("Dados enviados. Obrigado! A agência vai confirmar consigo.", "ok");
          for (const row of rows) row.files.disabled = true;
          submit.hidden = true;
        } else {
          say(
            "Os dados foram enviados, mas alguns ficheiros falharam. Pode tentar de novo.",
            "bad",
          );
          submit.textContent = "Enviar ficheiros em falta";
        }
      } finally {
        busy = false;
        submit.disabled = false;
      }
    })();
  });
};
