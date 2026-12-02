import { renderForm, type RenderDefinition, type SubmitResult } from "@travelos/form-widget";

import { createApi, type PublicApi } from "./api.js";
import { readConfig, type SiteConfig } from "./config.js";
import { h } from "./dom.js";
import { clearDraft, fillDraft, loadDraft, saveDraft } from "./draft.js";
import { failureMessage, SEND_FAILED } from "./messages.js";
import { createTokenSource, tokenFailureKind, type TokenSource } from "./turnstile.js";

export const FORM_ATTRIBUTE = "data-travelos-form";
const MOUNTED = "data-travelos-mounted";

export interface WidgetDeps {
  readonly api: PublicApi;
  /** Builds the token source for one form; it gets the element Turnstile may draw a challenge in. */
  readonly tokens: (container: HTMLElement) => TokenSource;
}

const UNAVAILABLE = "Este formulário não está disponível neste momento.";

const toDefinition = (value: unknown): RenderDefinition | null => {
  if (typeof value !== "object" || value === null) return null;
  const candidate = value as Partial<RenderDefinition>;
  return typeof candidate.title === "string" &&
    typeof candidate.thankYou === "string" &&
    typeof candidate.consentText === "string" &&
    typeof candidate.style === "object" &&
    Array.isArray(candidate.fields)
    ? (candidate as RenderDefinition)
    : null;
};

const mountOne = async (host: HTMLElement, slug: string, deps: WidgetDeps): Promise<void> => {
  const formArea = h("div");
  const challenge = h("div");
  host.replaceChildren(formArea, challenge);
  const tokens = deps.tokens(challenge);

  const loaded = await deps.api.formDefinition(slug);
  const definition = loaded.ok ? toDefinition(loaded.value.definition) : null;
  if (definition === null) {
    formArea.replaceChildren(
      h(
        "p",
        { role: "status", lang: "pt-PT" },
        loaded.ok || loaded.kind === "not_found" ? UNAVAILABLE : SEND_FAILED,
      ),
    );
    return;
  }

  const onSubmit = async (answers: Record<string, unknown>): Promise<SubmitResult> => {
    // Offline: keep what was typed and say so, without waiting for a script that cannot load.
    if (navigator.onLine === false) {
      saveDraft(slug, answers);
      return { ok: false, message: failureMessage("network") };
    }
    let proof: string;
    try {
      proof = await tokens.getToken();
    } catch (error) {
      const kind = tokenFailureKind(error);
      if (kind === "network") saveDraft(slug, answers);
      return { ok: false, message: failureMessage(kind) };
    }
    const result = await deps.api.submitForm(slug, answers, proof);
    if (result.ok) {
      clearDraft(slug);
      return { ok: true };
    }
    if (result.kind === "network" || result.kind === "server") saveDraft(slug, answers);
    return {
      ok: false,
      message: failureMessage(result.kind),
      ...(result.issues === undefined ? {} : { issues: result.issues }),
    };
  };

  renderForm(formArea, definition, { mode: "live", onSubmit });
  const draft = loadDraft(slug);
  if (draft !== null) fillDraft(formArea, draft);
};

/** Mounts the form into every `[data-travelos-form="<slug>"]` that has not been mounted yet. */
export const mountAll = async (root: ParentNode, deps: WidgetDeps): Promise<void> => {
  const hosts = [...root.querySelectorAll<HTMLElement>(`[${FORM_ATTRIBUTE}]`)].filter(
    (host) => !host.hasAttribute(MOUNTED),
  );
  await Promise.all(
    hosts.map((host) => {
      host.setAttribute(MOUNTED, "");
      return mountOne(host, host.getAttribute(FORM_ATTRIBUTE) ?? "", deps);
    }),
  );
};

export const defaultDeps = (config: SiteConfig = readConfig()): WidgetDeps => ({
  api: createApi(config),
  tokens: (container) => createTokenSource(container, config.turnstileSiteKey),
});

/** Starts as soon as the page can be read; the script is loaded with `async`, so it may run at any time. */
export const autoStart = (doc: Document = document): void => {
  const start = (): void => void mountAll(doc, defaultDeps());
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
};
