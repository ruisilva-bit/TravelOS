interface ImportMetaEnv {
  readonly VITE_FUNCTIONS_ORIGIN?: string;
  readonly VITE_TURNSTILE_SITE_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
