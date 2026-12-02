import {
  renderProposalBody,
  renderProposalNotice,
  type ProposalPageView,
} from "@travelos/proposal-renderer";
import { PublicQuotePayloadV1Schema } from "@travelos/contracts/share";

import type { PageDataReply, PublicApi } from "./api.js";
import { failureMessage } from "./messages.js";
import { mountTravellerForm } from "./travellers.js";
import { tokenFailureKind, type TokenSource } from "./turnstile.js";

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
        } catch (error) {
          setMessage(msg, failureMessage(tokenFailureKind(error)), "bad");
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
        } catch (error) {
          setMessage(msg, failureMessage(tokenFailureKind(error)), "bad");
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

const showNotice = (
  root: HTMLElement,
  kind: "superseded" | "expired" | "unavailable",
  expiresAt: string | null,
): void => {
  root.innerHTML = renderProposalNotice(
    kind,
    expiresAt === null || Number.isNaN(Date.parse(expiresAt))
      ? undefined
      : todayInLisbon(new Date(expiresAt)),
  );
  document.title = "Proposta";
};

/** Which "sent already" flag belongs to this link, kept for this browser tab only. It holds no personal data. */
const SENT_KEY = (token: string): string => `travelos-traveller-data-sent:${token.slice(0, 10)}`;
const sentBefore = (token: string): boolean => {
  try {
    return sessionStorage.getItem(SENT_KEY(token)) === "1";
  } catch {
    return false;
  }
};
const rememberSent = (token: string): void => {
  try {
    sessionStorage.setItem(SENT_KEY(token), "1");
  } catch {
    // Not remembered: the form simply shows again after a reload.
  }
};

/** What the page shows for one answer of page-data about a QUOTE. */
export const renderQuote = (
  root: HTMLElement,
  token: string,
  reply: PageDataReply,
  deps: PageDeps,
  reload: () => Promise<void>,
): void => {
  const { state } = reply;
  if (state.expired) {
    showNotice(root, "expired", state.expiresAt);
    return;
  }
  if (reply.payload === null) {
    showNotice(root, state.latest ? "expired" : "superseded", state.expiresAt);
    return;
  }
  // Never draw a snapshot that is not exactly the contract: anything else is treated as an unavailable link.
  const parsed = PublicQuotePayloadV1Schema.safeParse(reply.payload);
  if (!parsed.success) {
    showNotice(root, "unavailable", null);
    return;
  }
  const { payment, ...payload } = parsed.data;
  const today = todayInLisbon(deps.now());
  const view: ProposalPageView = {
    payload,
    token: "",
    isLatest: state.latest,
    state: state.accepted ? "ACCEPTED" : "SENT",
    accepted: null,
    flash: null,
    today,
    mode: "public",
    payment: payment ?? null,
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
      alreadySent: sentBefore(token),
      onSent: () => rememberSent(token),
    });
  }
};
