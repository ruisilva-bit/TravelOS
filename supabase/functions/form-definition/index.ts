// Deno entrypoint for the form-definition Edge Function. Thin wiring only: the logic and its tests live in ../_shared.
// Connects as the service_role inside each transaction (SET LOCAL ROLE), so grants are the ones tested in
// tests/supabase/exchange.test.ts. Secrets: TURNSTILE_SECRET, IP_HASH_SALT, PUBLIC_SITE_ORIGIN, ALLOWED_ORIGINS.
import postgres from "npm:postgres@3.4.7";

import { createRuntimeDeps, route } from "../_shared/runtime.ts";
import { handleFormDefinition } from "../_shared/form-definition.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL") ?? "", { max: 3, prepare: false });

const deps = createRuntimeDeps({
  env: (name) => Deno.env.get(name),
  fetch: (input, init) => fetch(input, init),
  query: async (text, params) =>
    sql.begin(async (tx) => {
      await tx.unsafe("SET LOCAL ROLE service_role");
      return [...(await tx.unsafe(text, [...params] as never[]))];
    }),
});

Deno.serve(route(deps, handleFormDefinition, "forms"));
