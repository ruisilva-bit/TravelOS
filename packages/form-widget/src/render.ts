import { el } from "./dom.js";
import { createFieldView, type FieldView } from "./field-views.js";
import { validateAnswers, type AnswerIssue } from "./form-answers.js";
import { issueMessage, TEXT } from "./messages.js";
import { attachWidgetStyles, styleVariables } from "./style.js";
import type { RenderDefinition, RenderedForm, RenderOptions } from "./types.js";

let renderCounter = 0;

/**
 * Draws a request form into `container`. The same code draws the builder preview and the website widget,
 * so what the agent sees is what the customer gets. Everything is built from text nodes (no innerHTML).
 */
export const renderForm = (
  container: HTMLElement,
  definition: RenderDefinition,
  options: RenderOptions,
): RenderedForm => {
  renderCounter += 1;
  const uid = `tos${String(renderCounter)}`;
  const preview = options.mode === "preview";
  let destroyed = false;
  let submitting = false;

  const views: FieldView[] = definition.fields.map((field) =>
    createFieldView(field, { uid, consentText: definition.consentText }),
  );
  const byKey = new Map(views.map((view) => [view.key, view]));

  const titleId = `${uid}-title`;
  const summary = el("p", { class: "tos-summary", role: "alert", hidden: true });
  const failure = el("p", { class: "tos-fail", role: "alert", hidden: true });
  const submit = el("button", { type: "submit", class: "tos-button" }, TEXT.submit);
  if (preview) submit.disabled = true;
  const form = el(
    "form",
    { novalidate: true, "aria-labelledby": titleId },
    el("h2", { id: titleId }, definition.title),
    definition.intro === undefined ? null : el("p", { class: "tos-intro" }, definition.intro),
    summary,
    ...views.map((view) => view.element),
    failure,
    submit,
    preview ? el("p", { class: "tos-note" }, TEXT.previewNote) : null,
  );
  const thanks = el("div", { class: "tos-thanks", role: "status", tabindex: "-1", hidden: true });
  thanks.textContent = definition.thankYou;

  const root = el("div", { class: "tos-form", lang: "pt-PT" }, form, thanks);
  attachWidgetStyles(root);
  for (const [name, value] of Object.entries(styleVariables(definition.style))) {
    root.style.setProperty(name, value);
  }
  container.replaceChildren(root);

  const showIssues = (issues: readonly AnswerIssue[]): void => {
    const shown = new Set<string>();
    for (const view of views) view.showError(null);
    let first: FieldView | undefined;
    for (const issue of issues) {
      const view = byKey.get(issue.key);
      if (view === undefined || shown.has(issue.key)) continue;
      shown.add(issue.key);
      view.showError(issueMessage(issue.code));
      first ??= view;
    }
    summary.hidden = shown.size === 0;
    summary.textContent = shown.size === 0 ? "" : TEXT.summary;
    first?.focus();
  };

  const onSubmit = async (event: Event): Promise<void> => {
    event.preventDefault();
    if (preview || submitting || destroyed) return;
    failure.hidden = true;
    const answers: Record<string, unknown> = {};
    for (const view of views) {
      const value = view.read();
      if (value !== undefined) answers[view.key] = value;
    }
    const result = validateAnswers(definition, answers);
    if (!result.ok) {
      showIssues(result.issues);
      return;
    }
    showIssues([]);
    submitting = true;
    submit.disabled = true;
    submit.textContent = TEXT.submitting;
    form.setAttribute("aria-busy", "true");
    let outcome;
    try {
      outcome = (await options.onSubmit?.(result.normalized)) ?? ({ ok: true } as const);
    } catch {
      outcome = { ok: false, message: TEXT.sendFailed } as const;
    }
    if (destroyed) return;
    submitting = false;
    form.removeAttribute("aria-busy");
    if (outcome.ok) {
      form.hidden = true;
      thanks.hidden = false;
      thanks.focus();
      return;
    }
    submit.disabled = false;
    submit.textContent = TEXT.submit;
    if (outcome.issues !== undefined && outcome.issues.length > 0) showIssues(outcome.issues);
    failure.textContent = outcome.message ?? TEXT.sendFailed;
    failure.hidden = false;
  };
  form.addEventListener("submit", (event) => void onSubmit(event));

  return {
    destroy: () => {
      destroyed = true;
      if (root.parentNode === container) container.replaceChildren();
    },
  };
};

/** The builder's live preview: the real form with the submit button disabled. */
export const renderFormPreview = (container: HTMLElement, draft: RenderDefinition): RenderedForm =>
  renderForm(container, draft, { mode: "preview" });
