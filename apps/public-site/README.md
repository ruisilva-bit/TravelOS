# Site público (widget e páginas de clientes)

Sem login. Tudo o que é público passa pelas Edge Functions do Supabase (`supabase/README.md`).

- `widget.js`: formulário do pedido para o site da agência. Colar o código que o TravelOS mostra
  em Definições, Formulários: `<div data-travelos-form="<slug>"></div><script src="https://propostas.<dominio>/widget.js" async></script>`.
  Sem `<style>` em linha: usa uma folha de estilos construída por script (funciona com CSP restrita no site da agência).
  Se o envio falhar por rede, o rascunho fica no `localStorage` do visitante.
- `/p/#<token>`: página do cliente para propostas (QUOTE) e documentação da viagem (TRIP_DOCS).
  O token vem do fragmento (`#`), que o navegador nunca envia a ninguém. `Referrer-Policy: no-referrer`.
  Único script de terceiros: Cloudflare Turnstile.

## Variáveis (build, públicas, sem segredos)

Ver `.env.example`.

- `VITE_FUNCTIONS_ORIGIN`: endereço das funções, sem `/` final (ex.: `https://<ref>.functions.supabase.co`).
  Também entra na `connect-src` do `_headers` (substituído no build).
- `VITE_TURNSTILE_SITE_KEY`: chave pública do Turnstile.

## Publicar no Cloudflare Pages

1. Pages, ligar ao repositório, ramo de produção.
2. Build command: `pnpm install --frozen-lockfile && pnpm --filter @travelos/public-site build`
3. Build output directory: `apps/public-site/dist`
4. Variáveis acima em Settings, Environment variables (Production).
5. Domínio personalizado `propostas.<dominio-da-agencia>`. O registo DNS só se cria com o Rui (Tarefa 13).
6. No Supabase, `PUBLIC_SITE_ORIGIN` tem de ser esse domínio.

## Testes

- Unitários (jsdom): `pnpm test` (fazem parte do `pnpm check`).
- Navegador, com funções simuladas e a CSP real: não faz parte do `pnpm check`.
  `PUBLIC_SITE_SHOTS_DIR=<pasta> pnpm exec playwright test -c apps/public-site/e2e/playwright.config.ts --trace off`
