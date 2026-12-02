import {
  renderProposalBody,
  renderProposalNotice,
  type ProposalPageView,
} from "@travelos/proposal-renderer";
import type { QuoteProposalV1 } from "@travelos/contracts/share";

import type { PageDataReply, PublicApi } from "./api.js";
import { failureMessage } from "./messages.js";
import { mountTravellerForm } from "./travellers.js";
import type { TokenSource } from "./turnstile.js";

export interface PageDeps {
  readonly api: PublicApi;
  readonly tokens: TokenSource;
  readonly now: () => Date;
}

/** Today's calendar date in Lisbon, the agency's clock, as YYYY-MM-DD. */
export const todayInLisbon = (now: Date): string =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Lisbon" }).format(now);

const setMessage = (target: Element | null, text: string, tone: "ok" | "bad"): void => {
  if (target === null) return;
  target.textContent = text;
  target.className = `form-msg ${tone}`;
};

const wireAccept = (
  root: HTMLElement,
  token: string,
  deps: PageDeps,
  reload: () => Promise<void>,
): void => {
  const form = root.querySelector<HTMLFormElement>('form[data-public-action="accept"]');
  if (form === null) return;
  const msg = form.querySelector("[data-msg]");
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = (form.elements.namedItem("name") as HTMLInputElement).value.trim();
    const confirm = (form.elements.namedItem("confirm") as HTMLInputElement).checked;
    if (name === "" || !confirm) {
      setMessage(msg, "Indique o seu nome completo e confirme que aceita as condições.", "bad");
      return;
    }
    if (button !== null) button.disabled = true;
    void (async () => {
      try {
        let turnstile: string;
        try {
          turnstile = await deps.tokens.getToken();
        } catch {
          setMessage(msg, failureMessage("captcha"), "bad");
          return;
        }
        const result = await deps.api.action(token, "ACCEPT", {}, turnstile);
        if (!result.ok) {
          setMessage(msg, failureMessage(result.kind), "bad");
          return;
        }
        await reload();
        root.querySelector("#proximos-passos")?.scrollIntoView();
      } finally {
        if (button !== null) button.disabled = false;
      }
    })();
  });
};

const wireChanges = (root: HTMLElement, token: string, deps: PageDeps): void => {
  const form = root.querySelector<HTMLFormElement>('form[data-public-action="request-changes"]');
  if (form === null) return;
  const area = form.elements.namedItem("text") as HTMLTextAreaElement;
  const counter = form.querySelector("[data-count]");
  const msg = form.querySelector("[data-msg]");
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  area.addEventListener("input", () => {
    if (counter !== null) counter.textContent = String(area.value.length);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = area.value.trim();
    if (text === "") {
      setMessage(msg, "Escreva o que gostaria de mudar.", "bad");
      return;
    }
    if (text.length > 2000) {
      setMessage(msg, "O texto é demasiado longo. O máximo são 2000 caracteres.", "bad");
      return;
    }
    if (button !== null) button.disabled = true;
    void (async () => {
      let sent = false;
      try {
        let turnstile: string;
        try {
          turnstile = await deps.tokens.getToken();
        } catch {
          setMessage(msg, failureMessage("captcha"), "bad");
          return;
        }
        const result = await deps.api.action(token, "REQUEST_CHANGES", { text }, turnstile);
        if (!result.ok) {
          setMessage(msg, failureMessage(result.kind), "bad");
          return;
        }
        sent = true;
        area.disabled = true;
        setMessage(msg, "Pedido enviado. A agência vai preparar uma nova proposta.", "ok");
        if (button !== null) button.hidden = true;
      } finally {
        if (button !== null && !sent) button.disabled = false;
      }
    })();
  });
};

/** What the page shows for one answer of page-data about a QUOTE. */
export const renderQuote = (
  root: HTMLElement,
  token: string,
  reply: PageDataReply,
  deps: PageDeps,
  reload: () => Promise<void>,
): void => {
  const payload = reply.payload as QuoteProposalV1 | null;
  if (payload === null) {
    root.innerHTML = renderProposalNotice(reply.state.latest ? "expired" : "superseded");
    document.title = "Proposta";
    return;
  }
  const today = todayInLisbon(deps.now());
  const view: ProposalPageView = {
    payload,
    token: "",
    isLatest: reply.state.latest,
    state: reply.state.accepted ? "ACCEPTED" : "SENT",
    accepted: null,
    flash: null,
    today,
    mode: "public",
  };
  root.innerHTML = renderProposalBody(view);
  document.title = `${payload.quote.title} · ${payload.agency.displayName}`;
  wireAccept(root, token, deps, reload);
  wireChanges(root, token, deps);
  const slot = root.querySelector<HTMLElement>("#viajantes");
  if (slot !== null) {
    const count = Number(slot.dataset["travellers"] ?? "1");
    mountTravellerForm(slot, Number.isInteger(count) && count > 0 ? count : 1, {
      api: deps.api,
      tokens: deps.tokens,
      token,
      today,
    });
  }
};
