/** The only third-party script the pages load: Cloudflare Turnstile, for bot protection on every send. */
const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface TurnstileApi {
  render(
    container: HTMLElement,
    options: {
      sitekey: string;
      execution: "execute";
      appearance: "interaction-only";
      callback: (token: string) => void;
      "error-callback": () => void;
      "expired-callback": () => void;
      language: string;
    },
  ): string;
  execute(widgetId: string): void;
  reset(widgetId: string): void;
}

interface TurnstileWindow {
  turnstile?: TurnstileApi;
}

/** The Turnstile script could not be loaded (offline, blocked): to the visitor this is a network problem. */
export class TurnstileUnavailableError extends Error {}

export interface TokenSource {
  /** A fresh single-use token. Rejects when the check could not be completed. */
  getToken(): Promise<string>;
}

/** An element with id="turnstile" would also show up as window.turnstile, so check it is really the API. */
const apiOf = (doc: Document): TurnstileApi | undefined => {
  const candidate = (doc.defaultView as unknown as TurnstileWindow | null)?.turnstile;
  return typeof candidate?.render === "function" ? candidate : undefined;
};

const loadScript = (doc: Document): Promise<TurnstileApi> =>
  new Promise((resolve, reject) => {
    const present = apiOf(doc);
    if (present !== undefined) {
      resolve(present);
      return;
    }
    const script = doc.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.referrerPolicy = "no-referrer";
    script.addEventListener("load", () => {
      const api = apiOf(doc);
      if (api === undefined) reject(new TurnstileUnavailableError("turnstile missing"));
      else resolve(api);
    });
    script.addEventListener("error", () =>
      reject(new TurnstileUnavailableError("turnstile blocked")),
    );
    doc.head.append(script);
  });

/**
 * Renders Turnstile once into `container` and hands out one token per call. The challenge only becomes
 * visible when Turnstile needs the person to interact.
 */
export const createTokenSource = (
  container: HTMLElement,
  siteKey: string,
  loader: (doc: Document) => Promise<TurnstileApi> = loadScript,
): TokenSource => {
  let widget: Promise<{ api: TurnstileApi; id: string }> | null = null;
  let pending: { resolve: (token: string) => void; reject: (error: Error) => void } | null = null;

  const settle = (token: string | null): void => {
    const current = pending;
    pending = null;
    if (current === null) return;
    if (token === null) current.reject(new Error("turnstile failed"));
    else current.resolve(token);
  };

  const ensure = (): Promise<{ api: TurnstileApi; id: string }> => {
    widget ??= loader(container.ownerDocument).then((api) => ({
      api,
      id: api.render(container, {
        sitekey: siteKey,
        execution: "execute",
        appearance: "interaction-only",
        language: "pt",
        callback: (token) => settle(token),
        "error-callback": () => settle(null),
        "expired-callback": () => settle(null),
      }),
    }));
    return widget;
  };

  return {
    getToken: async () => {
      if (siteKey === "") throw new Error("no site key");
      const { api, id } = await ensure();
      return new Promise<string>((resolve, reject) => {
        settle(null);
        pending = { resolve, reject };
        api.reset(id);
        api.execute(id);
      });
    },
  };
};

/** "network" when the check could not even load (keep the draft, say try again); "captcha" when it failed or was refused. */
export const tokenFailureKind = (error: unknown): "network" | "captcha" =>
  error instanceof TurnstileUnavailableError ? "network" : "captcha";
