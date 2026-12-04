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

const ISO_DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u;

/** The day a notice names: a YYYY-MM-DD day as it is, or an instant as the Lisbon calendar day. */
const dayOf = (value: string): string | undefined => {
  if (ISO_DAY.test(value)) return value;
  return Number.isNaN(Date.parse(value)) ? undefined : todayInLisbon(new Date(value));
};

const showNotice = (
  root: HTMLElement,
  kind: "superseded" | "expired" | "unavailable",
  day: string | null,
): void => {
  root.innerHTML = renderProposalNotice(kind, day === null ? undefined : dayOf(day));
  document.title = "Proposta";
};

/** The validity date of the proposal, when the reply carries a proposal that matches the contract. */
const proposalValidUntil = (reply: PageDataReply): string | null => {
  if (reply.payload === null) return null;
  const parsed = PublicQuotePayloadV1Schema.safeParse(reply.payload);
  return parsed.success ? parsed.data.quote.validUntil : null;
};

/**
 * Which "sent already" flag belongs to this link, kept for this browser tab only. The key holds a hash of the
 * token, never the token or any part of it, and no personal data.
 */
const sentKey = async (token: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  return `travelos-traveller-data-sent:${hex.slice(0, 16)}`;
};
const sentBefore = async (token: string): Promise<boolean> => {
  try {
    return sessionStorage.getItem(await sentKey(token)) === "1";
  } catch {
    return false;
  }
};
const rememberSent = async (token: string): Promise<void> => {
  try {
    sessionStorage.setItem(await sentKey(token), "1");
  } catch {
    // Not remembered: the form simply shows again after a reload.
  }
};

/** What the page shows for one answer of page-data about a QUOTE. */
export const renderQuote = async (
  root: HTMLElement,
  token: string,
  reply: PageDataReply,
  deps: PageDeps,
  reload: () => Promise<void>,
): Promise<void> => {
  const { state } = reply;
  // A quote's notice names the proposal's own validity date; the link's expiry is only the fallback.
  const expiredOn = proposalValidUntil(reply) ?? state.expiresAt;
  if (state.expired) {
    showNotice(root, "expired", expiredOn);
    return;
  }
  if (reply.payload === null) {
    showNotice(root, state.latest ? "expired" : "superseded", expiredOn);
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
    // Snapshot pictures are published files of this link: the download function serves them inline.
    imageUrl: (imageId) => `${deps.api.downloadUrl(token, imageId)}&inline=1`,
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
      alreadySent: await sentBefore(token),
      onSent: () => void rememberSent(token),
    });
  }
};
