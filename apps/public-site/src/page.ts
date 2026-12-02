import type { PageDataReply } from "./api.js";
import { createApi } from "./api.js";
import { readConfig } from "./config.js";
import { failureMessage, SEND_FAILED } from "./messages.js";
import { h } from "./dom.js";
import { renderQuote, type PageDeps } from "./proposal-page.js";
import { applyProposalStyle } from "./style.js";
import { renderTripDocs } from "./trip-docs-page.js";
import { createTokenSource } from "./turnstile.js";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

/** The link's secret lives in the part after "#": browsers never send it to any server on their own. */
export const tokenFromHash = (hash: string): string | null => {
  const token = hash.startsWith("#") ? hash.slice(1) : hash;
  return TOKEN_PATTERN.test(token) ? token : null;
};

const showNotice = (root: HTMLElement, text: string, retry?: () => void): void => {
  document.title = "Ligação indisponível";
  root.replaceChildren(
    h(
      "main",
      { class: "wrap notice" },
      h("h1", {}, text === SEND_FAILED ? "Sem ligação" : "Ligação indisponível"),
      h("p", {}, text),
      retry === undefined
        ? null
        : h("button", { type: "button", class: "tf-button" }, "Tentar de novo"),
    ),
  );
  const button = root.querySelector("button");
  if (button !== null && retry !== undefined) button.addEventListener("click", retry);
};

/** Loads the page for the token in the address and draws it by kind. */
export const startPage = async (
  root: HTMLElement,
  challenge: HTMLElement,
  hash: string,
  deps: Partial<PageDeps> = {},
): Promise<void> => {
  const config = readConfig();
  const token = tokenFromHash(hash);
  if (token === null) {
    showNotice(root, failureMessage("not_found"));
    return;
  }
  const full: PageDeps = {
    api: deps.api ?? createApi(config),
    tokens: deps.tokens ?? createTokenSource(challenge, config.turnstileSiteKey),
    now: deps.now ?? (() => new Date()),
  };

  const load = async (): Promise<void> => {
    const result = await full.api.pageData(token);
    if (!result.ok) {
      showNotice(
        root,
        result.kind === "network" || result.kind === "server"
          ? SEND_FAILED
          : failureMessage("not_found"),
        result.kind === "network" || result.kind === "server" ? () => void load() : undefined,
      );
      return;
    }
    const reply: PageDataReply = result.value;
    if (reply.kind === "TRIP_DOCS") renderTripDocs(root, token, reply, full.api);
    else await renderQuote(root, token, reply, full, load);
  };
  await load();
};

export const boot = (): void => {
  applyProposalStyle();
  const root = document.getElementById("app");
  const challenge = document.getElementById("challenge");
  if (root === null || challenge === null) return;
  void startPage(root, challenge, location.hash);
  // Pasting another link into the same tab only changes the fragment: reload so nothing of the old page stays.
  window.addEventListener("hashchange", () => location.reload());
};
