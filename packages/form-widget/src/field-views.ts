import { countryOptions } from "./countries.js";
import { el } from "./dom.js";
import { TEXT } from "./messages.js";
import type { RenderField } from "./types.js";

/** One drawn question: its element, how to read the answer, and how to show or clear a problem. */
export interface FieldView {
  readonly key: string;
  readonly element: HTMLElement;
  read(): unknown;
  showError(message: string | null): void;
  focus(): void;
}

interface Context {
  readonly uid: string;
  readonly consentText: string;
}

const requiredMark = (field: RenderField): Node | null =>
  field.required
    ? el(
        "span",
        {},
        el("span", { class: "tos-req", "aria-hidden": "true" }, "*"),
        el("span", { class: "tos-sr" }, ` (${TEXT.required})`),
      )
    : null;

const countriesCache: { options: ReturnType<typeof countryOptions> | null } = { options: null };

const inputFor = (
  field: RenderField,
  id: string,
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement => {
  const base = { id, class: "tos-input", name: field.key };
  if (field.type === "longtext") return el("textarea", { ...base, rows: "4", maxlength: "3000" });
  if (field.type === "select" || field.type === "country") {
    const select = el("select", base, el("option", { value: "" }, TEXT.choose));
    if (field.type === "country") {
      countriesCache.options ??= countryOptions();
      for (const country of countriesCache.options) {
        select.append(el("option", { value: country.code }, country.name));
      }
    } else {
      for (const option of field.options ?? [])
        select.append(el("option", { value: option }, option));
    }
    return select;
  }
  if (field.type === "number") {
    return el("input", { ...base, type: "number", min: "0", step: "1", inputmode: "numeric" });
  }
  if (field.type === "date") return el("input", { ...base, type: "date" });
  if (field.key === "email") {
    return el("input", { ...base, type: "email", autocomplete: "email", maxlength: "254" });
  }
  if (field.key === "phone") {
    return el("input", { ...base, type: "tel", autocomplete: "tel", maxlength: "40" });
  }
  return el("input", {
    ...base,
    type: "text",
    maxlength: "300",
    autocomplete: field.key === "name" ? "name" : undefined,
  });
};

const errorLine = (id: string): HTMLElement => el("p", { class: "tos-error", id, hidden: true });
const helpLine = (field: RenderField, id: string): HTMLElement | null =>
  field.help === undefined ? null : el("p", { class: "tos-help", id }, field.help);

const describedBy = (field: RenderField, helpId: string, errorId: string): string =>
  field.help === undefined ? errorId : `${helpId} ${errorId}`;

/** A single input, select or textarea with its label. */
const simpleView = (field: RenderField, context: Context): FieldView => {
  const id = `${context.uid}-${field.key}`;
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const control = inputFor(field, id);
  control.setAttribute("aria-describedby", describedBy(field, helpId, errorId));
  if (field.required) control.setAttribute("aria-required", "true");
  const error = errorLine(errorId);
  const element = el(
    "div",
    { class: "tos-field", "data-key": field.key },
    el("label", { class: "tos-label", for: id }, field.label, requiredMark(field)),
    helpLine(field, helpId),
    control,
    error,
  );
  return {
    key: field.key,
    element,
    read: () => (control.value === "" ? undefined : control.value),
    showError: (message) => {
      error.hidden = message === null;
      error.textContent = message ?? "";
      if (message === null) control.removeAttribute("aria-invalid");
      else control.setAttribute("aria-invalid", "true");
    },
    focus: () => control.focus(),
  };
};

/** Two date inputs, one fieldset. An empty range reads as missing; a half-filled one stays invalid. */
const dateRangeView = (field: RenderField, context: Context): FieldView => {
  const id = `${context.uid}-${field.key}`;
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const dateInput = (suffix: string): HTMLInputElement =>
    el("input", {
      id: `${id}-${suffix}`,
      class: "tos-input",
      type: "date",
      name: `${field.key}_${suffix}`,
      "aria-describedby": describedBy(field, helpId, errorId),
      "aria-required": field.required ? "true" : undefined,
    });
  const start = dateInput("start");
  const end = dateInput("end");
  const error = errorLine(errorId);
  const element = el(
    "fieldset",
    { class: "tos-field", "data-key": field.key },
    el("legend", {}, field.label, requiredMark(field)),
    helpLine(field, helpId),
    el(
      "div",
      { class: "tos-dates" },
      el("label", { class: "tos-date", for: start.id }, el("span", {}, TEXT.from), start),
      el("label", { class: "tos-date", for: end.id }, el("span", {}, TEXT.to), end),
    ),
    error,
  );
  return {
    key: field.key,
    element,
    read: () =>
      start.value === "" && end.value === "" ? undefined : { start: start.value, end: end.value },
    showError: (message) => {
      error.hidden = message === null;
      error.textContent = message ?? "";
      for (const input of [start, end]) {
        if (message === null) input.removeAttribute("aria-invalid");
        else input.setAttribute("aria-invalid", "true");
      }
    },
    focus: () => start.focus(),
  };
};

/** Check boxes, one fieldset. Reads as the list of ticked options. */
const multiselectView = (field: RenderField, context: Context): FieldView => {
  const id = `${context.uid}-${field.key}`;
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const boxes = (field.options ?? []).map((option, index) =>
    el("input", { id: `${id}-${String(index)}`, type: "checkbox", name: field.key, value: option }),
  );
  const error = errorLine(errorId);
  const element = el(
    "fieldset",
    {
      class: "tos-field",
      "data-key": field.key,
      "aria-describedby": describedBy(field, helpId, errorId),
    },
    el("legend", {}, field.label, requiredMark(field)),
    helpLine(field, helpId),
    ...boxes.map((box) => el("label", { class: "tos-option", for: box.id }, box, box.value)),
    error,
  );
  return {
    key: field.key,
    element,
    read: () => boxes.filter((box) => box.checked).map((box) => box.value),
    showError: (message) => {
      error.hidden = message === null;
      error.textContent = message ?? "";
    },
    focus: () => boxes[0]?.focus(),
  };
};

/** A single check box. The consent field shows the form's configurable consent text as its label. */
const checkboxView = (field: RenderField, context: Context): FieldView => {
  const id = `${context.uid}-${field.key}`;
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  const box = el("input", {
    id,
    type: "checkbox",
    name: field.key,
    "aria-describedby": describedBy(field, helpId, errorId),
    "aria-required": field.required ? "true" : undefined,
  });
  const error = errorLine(errorId);
  const text = field.key === "consent" ? context.consentText : field.label;
  const element = el(
    "div",
    { class: "tos-field", "data-key": field.key },
    el("div", { class: "tos-check" }, box, el("label", { for: id }, text, requiredMark(field))),
    helpLine(field, helpId),
    error,
  );
  return {
    key: field.key,
    element,
    read: () => box.checked,
    showError: (message) => {
      error.hidden = message === null;
      error.textContent = message ?? "";
      if (message === null) box.removeAttribute("aria-invalid");
      else box.setAttribute("aria-invalid", "true");
    },
    focus: () => box.focus(),
  };
};

export const createFieldView = (field: RenderField, context: Context): FieldView => {
  switch (field.type) {
    case "daterange":
      return dateRangeView(field, context);
    case "multiselect":
      return multiselectView(field, context);
    case "boolean":
      return checkboxView(field, context);
    default:
      return simpleView(field, context);
  }
};
