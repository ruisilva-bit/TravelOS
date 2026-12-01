// Wiring used by the Deno entrypoints. It only connects the ports to real implementations; no business rule
// lives here. Missing secrets throw at start-up, so a function without its secrets never answers requests.
import { webCrypto } from "./crypto.ts";
import type { ExchangeDeps } from "./deps.ts";
import { createExchangeDb, type SqlQuery } from "./exchange-db.ts";
import { preflightResponse } from "./http.ts";
import { createTurnstileVerifier } from "./turnstile.ts";

export type EnvLookup = (name: string) => string | undefined;

export type ExchangeHandler = (req: Request, deps: ExchangeDeps) => Promise<Response>;

const requireEnv = (env: EnvLookup, name: string): string => {
  const value = env(name);
  if (value === undefined || value.length === 0) throw new Error(`Missing secret ${name}`);
  return value;
};

export const createRuntimeDeps = (options: {
  readonly env: EnvLookup;
  readonly query: SqlQuery;
  readonly fetch: typeof fetch;
}): ExchangeDeps => ({
  db: createExchangeDb(options.query),
  crypto: webCrypto,
  turnstile: createTurnstileVerifier({
    secret: requireEnv(options.env, "TURNSTILE_SECRET"),
    fetch: options.fetch,
  }),
  now: () => new Date(),
  siteOrigin: requireEnv(options.env, "PUBLIC_SITE_ORIGIN"),
  ipHashKey: requireEnv(options.env, "IP_HASH_SALT"),
});

/** Answers the CORS preflight, then hands every other request to the handler. */
export const route =
  (deps: ExchangeDeps, handler: ExchangeHandler) =>
  (req: Request): Promise<Response> =>
    req.method === "OPTIONS"
      ? Promise.resolve(preflightResponse({ siteOrigin: deps.siteOrigin }))
      : handler(req, deps);
