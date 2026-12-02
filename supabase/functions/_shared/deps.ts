import type { CryptoPort } from "./crypto.ts";
import type { ExchangeDb } from "./db.ts";

// Everything a handler needs from the outside world. Tests inject fakes; the Deno entrypoints inject the
// real Turnstile verifier, the SQL adapter, the clock and the secrets from Supabase secrets.
export interface ExchangeDeps {
  readonly db: ExchangeDb;
  readonly crypto: CryptoPort;
  readonly turnstile: (token: string, remoteIp: string) => Promise<boolean>;
  readonly now: () => Date;
  /** Exact origin of the agency public pages (propostas.<dominio>): the only origin allowed on page, action and file endpoints. */
  readonly siteOrigin: string;
  /** Origins allowed on the website form endpoints: the agency's own site(s) and the public pages (ALLOWED_ORIGINS). */
  readonly allowedOrigins: readonly string[];
  /** Secret salt for ip_hash = HMAC-SHA-256(salt, IP). Lives only in Supabase secrets. */
  readonly ipHashKey: string;
}
