/** Where the Edge Functions live and which Turnstile site key to use. Both are public values injected at build time. */
export interface SiteConfig {
  /** No trailing slash. */
  readonly functionsOrigin: string;
  readonly turnstileSiteKey: string;
}

export const readConfig = (): SiteConfig => ({
  functionsOrigin: (import.meta.env.VITE_FUNCTIONS_ORIGIN ?? "").replace(/\/+$/u, ""),
  turnstileSiteKey: import.meta.env.VITE_TURNSTILE_SITE_KEY ?? "",
});
